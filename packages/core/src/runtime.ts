import { readFile } from 'node:fs/promises';
import { invoke } from './invoke.ts';
import { bundleProgram, isBroken, programPath } from './programs.ts';
import type { Capability } from './registry.ts';
import { runInSandbox, type Shape } from './sandbox/quickjs.ts';

// Every decision about what an agent may do, and every run. The runtime
// reaches the user only through RuntimeUi: it asks, shows output, and says
// what changed. How that looks is the app's business.

export type Rule = 'allow' | 'ask' | 'deny';
export type Policy = { read: Rule; readSensitive: Rule; mutating: 'allow' | 'ask' };
export const DEFAULT_POLICY: Policy = { read: 'allow', readSensitive: 'ask', mutating: 'ask' };

export type Agent = { name: string; groups: string[]; policy: Policy };

/** "root" is the user, running a program directly. */
export const ROOT = 'root';

export type Choice = { id: string; label: string };

/** A question only the runtime can raise: approvals and reads. */
export type Approval = {
  text: string;
  choices: Choice[];
  /** What is being sent or changed, shown with the question. */
  detail?: string;
  /** Whether a spoken answer may settle it. Changes and private data leaving the network need a key or a click. */
  voice: boolean;
};

/** How the runtime reaches the user. */
export type RuntimeUi = {
  /** Asks and resolves with the id of the chosen choice. An aborted `signal` answers "no". */
  ask(approval: Approval, signal?: AbortSignal): Promise<string>;
  /** Shows an output to the user. `readBy` names the agent that received it too. */
  show(title: string, value: unknown, readBy?: string): void;
  /** Says something the user should know, such as a policy change. */
  say(text: string): void;
  /** A program's console output: the user's screen, never the agent. */
  log(who: string, text: string): void;
};

/** A user who sees nothing and refuses every request: for evals and tests where nobody is there. */
export const HEADLESS: RuntimeUi = { ask: async () => 'no', show: () => {}, say: () => {}, log: () => {} };

/** What a run touched, for deciding where its output may go. `declined`: refusals the runtime wrote, safe to show any agent. */
export type Taint = { sensitive: boolean; caps: Set<string>; declined: string[] };

export const newTaint = (): Taint => ({ sensitive: false, caps: new Set(), declined: [] });

/** Wraps a wait on the user, so a run's time limit stops counting meanwhile. */
export type Hold = <T>(waiting: Promise<T>) => Promise<T>;

/** A run's time limit, or one for runs that give one value and one for runs that give many. */
export type Limit = number | { one: number; many: number };
const noHold: Hold = (waiting) => waiting;

export class Runtime {
  readonly agents = new Map<string, Agent>();

  constructor(
    readonly caps: Map<string, Capability>,
    private readonly ui: RuntimeUi,
  ) {}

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
   * `started` is told, once it starts, whether it gives many values and the
   * schemas it declares.
   */
  async *run(
    who: string,
    owner: string,
    name: string,
    input: unknown,
    signal: AbortSignal,
    taint: Taint,
    hold: Hold = noHold,
    started?: (shape: Shape) => void,
  ): AsyncGenerator<unknown> {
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
      const cap = this.caps.get(name.slice(5));
      if (cap) started?.({ many: cap.invokable.type !== 'request', schema: cap.schemaSource });
      yield* await open(name.slice(5), input);
      return;
    }
    if (!(await readFile(programPath(owner, name)).catch(() => undefined))) {
      throw new Error(`There is no program "${name}". Write it with write_program first.`);
    }
    if (isBroken(owner, name)) throw new Error(`~/${name}.ts has type errors. Fix them with write_program before running it.`);
    const log = (text: string) => this.ui.log(who, `~/${name}.ts: ${text.slice(0, 500)}`);
    yield* runInSandbox(await bundleProgram(owner, name, this.caps), input, { open, log, ...(started ? { started } : {}) }, signal);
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
      const answer = await hold(
        this.ui.ask(
          {
            text: `${who} wants to send data that may come from private data to ${cap.name}, which leaves your network.`,
            choices: [
              { id: 'once', label: 'allow once' },
              { id: 'no', label: 'no' },
            ],
            ...(shown ? { detail: shown } : {}),
            voice: false,
          },
          signal,
        ),
      );
      if (answer !== 'once') throw decline(`The user declined sending private data to ${cap.name}.`);
    }

    if (effect === 'none') return;
    const agent = this.agents.get(who);
    if (effect === 'mutating' && agent?.policy.mutating === 'allow') return;

    const choices: Choice[] =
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
    const text = `${who} ${verb}: ${description.toLowerCase()} (${cap.name})`;
    const answer = await hold(this.ui.ask({ text, choices, ...(shown ? { detail: shown } : {}), voice: false }, signal));
    if (answer === 'always' && agent) {
      agent.policy.mutating = 'allow';
      this.ui.say(`${who} may now make changes without asking. Undo with: policy ${who} mutating ask`);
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
      this.ui.show(title, value, who);
      return true;
    }
    this.ui.show(title, value);
    if (rule === 'deny') return false;

    const what = taint.sensitive ? 'private data' : 'this';
    const answer = await this.ui.ask({
      text: `${who} wants to read ${what} from ${[...taint.caps].join(', ')}.`,
      choices: [
        { id: 'once', label: 'once' },
        { id: 'always', label: `always for ${who}` },
        { id: 'no', label: 'no' },
      ],
      // Reading is not a change: a spoken answer may settle it.
      voice: true,
    });
    if (answer === 'always') {
      agent.policy[key] = 'allow';
      this.ui.say(`${who} may now read ${taint.sensitive ? 'private' : 'non-private'} data. Undo with: policy ${who} ${key === 'read' ? 'read' : 'read-sensitive'} ask`);
    }
    return answer !== 'no';
  }

  /**
   * Runs a program until it has given `max` values or its time limit has
   * passed. With a limit for each, it gets the one for what it turns out to
   * give, once it starts. Time spent waiting on the user doesn't count. Never
   * throws: a failure comes back as `error`, with the taint, so the caller can
   * decide who may see it. `schema` holds the schemas it declares, as zod source.
   */
  async collect(who: string, owner: string, name: string, input: unknown, max = 10, limit: Limit = 4000) {
    const controller = new AbortController();
    const taint = newTaint();
    const values: unknown[] = [];
    let timedOut = false;
    let error: unknown;

    // Until it says what it gives, the longer limit.
    let ms = typeof limit === 'number' ? limit : limit.one;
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

    let schema: string | undefined;
    const started = (shape: Shape) => {
      schema = shape.schema;
      if (typeof limit === 'number' || controller.signal.aborted) return;
      const next = shape.many ? limit.many : limit.one;
      const running = held === 0;
      if (running) {
        clearTimeout(timer);
        left -= Date.now() - since;
      }
      left += next - ms;
      ms = next;
      if (running) arm();
    };

    // Raced against the abort, so a capability that ignores its signal can't hold the turn past the limit.
    const stopped = new Promise<'stopped'>((resolve) => controller.signal.addEventListener('abort', () => resolve('stopped'), { once: true }));
    const iterator = this.run(who, owner, name, input, controller.signal, taint, hold, started);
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
    /** `limit`: the one it ran under. */
    return { values, taint, timedOut, error, schema, limit: ms };
  }
}
