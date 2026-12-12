import { readFile } from 'node:fs/promises';
import { invoke } from './invoke.ts';
import { bundleProgram, isBroken, programPath } from './programs.ts';
import { extractSchemas, type Capability } from './registry.ts';
import { runInSandbox } from './sandbox/quickjs.ts';

// Everything the page shows and every decision about what an agent may do.

export type Rule = 'allow' | 'ask' | 'deny';
export type Policy = { read: Rule; readSensitive: Rule; mutating: 'allow' | 'ask' };
export const DEFAULT_POLICY: Policy = { read: 'allow', readSensitive: 'ask', mutating: 'ask' };

export type Agent = { name: string; groups: string[]; policy: Policy };

/** "root" is the user, running a program directly. */
export const ROOT = 'root';

export type Option = { id: string; label: string };

export type PageEvent =
  | { kind: 'line'; who: string; text: string }
  | { kind: 'note'; who: string; text: string; detail?: string }
  | { kind: 'busy'; who: string; busy: boolean }
  | { kind: 'json'; id: string; title: string; value: unknown; collapsed?: boolean }
  | { kind: 'view'; id: string; who: string; title: string; html: string }
  | { kind: 'view-value'; id: string; value: unknown }
  | { kind: 'view-status'; id: string; status: 'done' | 'error'; error?: string }
  /** `voice`: whether a spoken answer may settle it. Destructive actions and data leaving the network need a key or a click. */
  | { kind: 'prompt'; id: string; from: 'system' | string; text: string; detail?: string; options: Option[]; voice: boolean }
  | { kind: 'prompt-done'; id: string; answer: string };

type Live = { id: string; who: string; title: string; stop: () => void };

/** What a run touched, for deciding where its output may go. `declined`: refusals the runtime wrote, safe to show any agent. */
export type Taint = { sensitive: boolean; caps: Set<string>; declined: string[] };

export const newTaint = (): Taint => ({ sensitive: false, caps: new Set(), declined: [] });

/** Wraps a wait on the user, so a run's time limit stops counting meanwhile. */
export type Hold = <T>(waiting: Promise<T>) => Promise<T>;
const noHold: Hold = (waiting) => waiting;

let ids = 0;
const nextId = (prefix: string) => `${prefix}${++ids}`;

export class Session {
  readonly agents = new Map<string, Agent>();
  readonly live = new Map<string, Live>();
  private readonly listeners = new Set<(event: PageEvent) => void>();
  private readonly history: PageEvent[] = [];
  private readonly prompts = new Map<string, { done: (answer: string) => void; voice: boolean }>();

  constructor(readonly caps: Map<string, Capability>) {}

  // ─── Page ──────────────────────────────────────────────────────────────────

  subscribe(listener: (event: PageEvent) => void) {
    // A view whose program has ended would come back empty: its values aren't replayed.
    for (const event of this.history) if (event.kind !== 'view' || this.live.has(event.id)) listener(event);
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event: PageEvent) {
    // Live values aren't replayed to a reloaded page; everything else is.
    if (event.kind !== 'view-value') this.history.push(event);
    for (const listener of this.listeners) listener(event);
  }

  say(who: string, text: string) {
    this.emit({ kind: 'line', who, text });
  }

  /** Shows a prompt and waits for the user's answer, the id of one option. */
  prompt(from: string, text: string, options: Option[], detail?: string, signal?: AbortSignal, voice = true): Promise<string> {
    const id = nextId('p');
    this.emit({ kind: 'prompt', id, from, text, options, voice, ...(detail ? { detail } : {}) });
    return new Promise((resolve) => {
      const onAbort = () => done('no');
      const done = (answer: string) => {
        if (!this.prompts.delete(id)) return;
        signal?.removeEventListener('abort', onAbort);
        this.emit({ kind: 'prompt-done', id, answer });
        resolve(answer);
      };
      this.prompts.set(id, { done, voice });
      if (signal?.aborted) return done('no');
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Settles a prompt. A spoken answer is ignored where the prompt needs a key or a click. */
  answer(id: string, answer: string, spoken = false): boolean {
    const prompt = this.prompts.get(id);
    if (!prompt || (spoken && !prompt.voice)) return false;
    prompt.done(answer);
    return true;
  }

  // ─── Agents ────────────────────────────────────────────────────────────────

  capsFor(who: string): Capability[] {
    const agent = this.agents.get(who);
    return [...this.caps.values()].filter((cap) => who === ROOT || agent?.groups.includes(cap.group));
  }

  // ─── Running programs ──────────────────────────────────────────────────────

  /**
   * Runs one of `who`'s programs. Capabilities it starts are checked against
   * `who`'s groups and policy; mutating ones ask first. `taint` collects what
   * the output is derived from. `hold` wraps every wait on the user.
   */
  async *run(who: string, owner: string, name: string, input: unknown, signal: AbortSignal, taint: Taint, hold: Hold = noHold): AsyncGenerator<unknown> {
    const open = async (capName: string, capInput: unknown) => {
      const cap = this.capsFor(who).find((c) => c.name === capName);
      if (!cap) throw new Error(`"caps/${capName}" isn't available to ${who}.`);
      await this.clear(who, cap, capInput, taint, signal, hold);
      taint.caps.add(cap.name);
      if (cap.invokable.sensitive) taint.sensitive = true;
      return invoke(cap.invokable, capInput, signal);
    };
    // A capability is an invokable too, so it runs without a program around it.
    if (name.startsWith('caps/')) {
      yield* await open(name.slice(5), input);
      return;
    }
    if (!(await readFile(programPath(owner, name)).catch(() => undefined))) {
      throw new Error(`There is no program "${name}". Write it with write_program first.`);
    }
    if (isBroken(owner, name)) throw new Error(`~/${name}.ts has type errors. Fix them with write_program before running it.`);
    const log = (text: string) => this.emit({ kind: 'note', who, text: `~/${name}.ts: ${text.slice(0, 500)}` });
    yield* runInSandbox(await bundleProgram(owner, name, this.caps), input, { open, log }, signal);
  }

  /** Asks the user where policy says to, before a capability starts. Throws if refused. */
  private async clear(who: string, cap: Capability, input: unknown, taint: Taint, signal: AbortSignal, hold: Hold) {
    const decline = (message: string) => {
      taint.declined.push(message);
      return new Error(message);
    };
    const { effect, external, description } = cap.invokable;
    const shown = input === undefined || input === null ? undefined : JSON.stringify(input, null, 2);

    if (external && taint.sensitive && cap.invokable.input) {
      const answer = await hold(this.prompt(
        'system',
        `${who} wants to send data that may come from private data to ${cap.name}, which leaves your network.`,
        [
          { id: 'once', label: 'allow once' },
          { id: 'no', label: 'no' },
        ],
        shown,
        signal,
        false,
      ));
      if (answer !== 'once') throw decline(`The user declined sending private data to ${cap.name}.`);
    }

    if (effect === 'none') return;
    const agent = this.agents.get(who);
    if (effect === 'mutating' && agent?.policy.mutating === 'allow') return;

    const options: Option[] =
      effect === 'destructive' || !agent
        ? [
            { id: 'once', label: 'yes' },
            { id: 'no', label: 'no' },
          ]
        : [
            { id: 'once', label: 'yes' },
            { id: 'always', label: `always for ${who}` },
            { id: 'no', label: 'no' },
          ];
    const verb = effect === 'destructive' ? 'wants to do something that may lose data' : 'wants to';
    // Changes need a key or a click: a misheard "yes" mustn't restart anything.
    const answer = await hold(this.prompt('system', `${who} ${verb}: ${description.toLowerCase()} (${cap.name})`, options, shown, signal, false));
    if (answer === 'always' && agent) {
      agent.policy.mutating = 'allow';
      this.say('system', `${who} may now make changes without asking. Undo with: policy ${who} mutating ask`);
    }
    if (answer === 'no') throw decline(`The user declined: ${description}.`);
  }

  /** Whether `who` may read what `taint` describes without being asked. A run that read nothing is always readable. */
  readable(who: string, taint: Taint): boolean {
    const agent = this.agents.get(who);
    if (!agent || taint.caps.size === 0) return true;
    return agent.policy[taint.sensitive ? 'readSensitive' : 'read'] === 'allow';
  }

  /**
   * Decides whether `who` may read an output derived from `taint`, asking if
   * policy says so. The user sees the output either way.
   */
  async mayRead(who: string, value: unknown, taint: Taint, title: string): Promise<boolean> {
    const agent = this.agents.get(who);
    if (!agent) return true;
    const key = taint.sensitive ? 'readSensitive' : 'read';
    const rule = agent.policy[key];
    if (rule === 'allow') {
      this.emit({ kind: 'json', id: nextId('j'), title: `${title} (read by ${who})`, value, collapsed: true });
      return true;
    }
    this.emit({ kind: 'json', id: nextId('j'), title, value });
    if (rule === 'deny') return false;

    const what = taint.sensitive ? 'private data' : 'this';
    const answer = await this.prompt('system', `${who} wants to read ${what} from ${[...taint.caps].join(', ')}.`, [
      { id: 'once', label: 'once' },
      { id: 'always', label: `always for ${who}` },
      { id: 'no', label: 'no' },
    ]);
    if (answer === 'always') {
      agent.policy[key] = 'allow';
      this.say('system', `${who} may now read ${taint.sensitive ? 'private' : 'non-private'} data. Undo with: policy ${who} ${key === 'read' ? 'read' : 'read-sensitive'} ask`);
    }
    return answer !== 'no';
  }

  /**
   * Runs a program until it has given `max` values or `ms` have passed. Time
   * spent waiting on the user doesn't count. Never throws: a failure comes back
   * as `error`, with the taint, so the caller can decide who may see it.
   */
  async collect(who: string, owner: string, name: string, input: unknown, max = 10, ms = 4000) {
    const controller = new AbortController();
    const taint = newTaint();
    const values: unknown[] = [];
    let timedOut = false;
    let error: unknown;

    let left = ms;
    let since = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      if (controller.signal.aborted) return;
      since = Date.now();
      timer = setTimeout(() => ((timedOut = true), controller.abort()), Math.max(0, left));
    };
    let held = 0;
    const hold: Hold = async (waiting) => {
      if (held++ === 0) {
        clearTimeout(timer);
        left -= Date.now() - since;
      }
      try {
        return await waiting;
      } finally {
        if (--held === 0) arm();
      }
    };

    // Raced against the abort, so a capability that ignores its signal can't hold the turn past the limit.
    const stopped = new Promise<'stopped'>((resolve) => controller.signal.addEventListener('abort', () => resolve('stopped'), { once: true }));
    const iterator = this.run(who, owner, name, input, controller.signal, taint, hold);
    arm();
    try {
      while (values.length < max) {
        const pending = iterator.next();
        pending.catch(() => {}); // If it loses the race, its later failure is nobody's to handle.
        const next = await Promise.race([pending, stopped]);
        if (next === 'stopped' || next.done) break;
        values.push(next.value);
      }
    } catch (err) {
      // A run stopped by its time limit isn't a failure: it gave what it had.
      if (!timedOut) error = err;
    } finally {
      clearTimeout(timer);
      controller.abort();
      // Not awaited: it may be stuck in a capability. The abort tells that capability to stop.
      iterator.return(undefined).catch(() => {});
    }
    return { values, taint, timedOut, error };
  }

  /** Shows a view and keeps its program running until it ends or is killed. */
  startView(who: string, owner: string, program: string, input: unknown, title: string, html: string) {
    const id = nextId('v');
    const controller = new AbortController();
    this.emit({ kind: 'view', id, who, title, html });
    this.live.set(id, { id, who, title, stop: () => controller.abort() });
    const taint = newTaint();
    void (async () => {
      try {
        for await (const value of this.run(who, owner, program, input, controller.signal, taint)) {
          this.emit({ kind: 'view-value', id, value });
        }
        this.emit({ kind: 'view-status', id, status: 'done' });
      } catch (err) {
        this.emit({ kind: 'view-status', id, status: 'error', error: err instanceof Error ? err.message : String(err) });
      } finally {
        this.live.delete(id);
      }
    })();
    return id;
  }

  /** The schemas a program or capability declares, as zod source. */
  async outputSchema(owner: string, name: string): Promise<string> {
    if (name.startsWith('caps/')) return this.caps.get(name.slice(5))?.schemaSource ?? '';
    const source = await readFile(programPath(owner, name), 'utf8');
    return extractSchemas(source) || "It declares no schemas: its output is whatever run returns, as typed by your code.";
  }
}
