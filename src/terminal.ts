import type { Surface } from '@ajit/agents';
import type { Choice, RuntimeUi } from '@ajit/core';
import type { Option, PageEvent } from '@ajit/protocol';

// What the page shows: the event log every page replays, open prompts, and
// live views. The runtime and the agents write here through their ports; the
// HTTP layer streams it out and brings answers back.

type Live = { id: string; who: string; title: string; stop: () => void };

/** Who may speak as what: the runtime's prompts come from "system", and no agent may take these names. */
export const RESERVED_NAMES = new Set(['system', 'user', 'root', 'router']);

export class Terminal implements Surface {
  readonly live = new Map<string, Live>();
  private readonly listeners = new Set<(event: PageEvent) => void>();
  private readonly history: PageEvent[] = [];
  private readonly prompts = new Map<string, { done: (answer: string) => void; voice: boolean }>();
  private ids = 0;

  private nextId(prefix: string) {
    return `${prefix}${++this.ids}`;
  }

  // ─── The event log ─────────────────────────────────────────────────────────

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

  note(who: string, text: string, detail?: string) {
    this.emit({ kind: 'note', who, text, ...(detail ? { detail } : {}) });
  }

  busy(who: string, busy: boolean) {
    this.emit({ kind: 'busy', who, busy });
  }

  /** Shows a value in the JSON view, collapsed when an agent read it too. */
  json(title: string, value: unknown, readBy?: string) {
    this.emit({ kind: 'json', id: this.nextId('j'), title: readBy ? `${title} (read by ${readBy})` : title, value, ...(readBy ? { collapsed: true } : {}) });
  }

  // ─── Prompts ───────────────────────────────────────────────────────────────

  /** Shows a prompt and waits for the user's answer, the id of one option. An aborted `signal` answers "no". */
  prompt(from: string, text: string, options: Option[], { detail, signal, voice = true }: { detail?: string; signal?: AbortSignal; voice?: boolean } = {}): Promise<string> {
    const id = this.nextId('p');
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

  /** Settles a prompt. A spoken answer is refused where the prompt needs a key or a click. */
  answer(id: string, answer: string, spoken = false): boolean {
    const prompt = this.prompts.get(id);
    if (!prompt || (spoken && !prompt.voice)) return false;
    prompt.done(answer);
    return true;
  }

  /** An agent's own question. Agents can't be named "system", so it never looks like an approval. */
  ask(who: string, question: string, choices: Choice[]): Promise<string> {
    return this.prompt(who, question, choices);
  }

  // ─── Views ─────────────────────────────────────────────────────────────────

  startView(who: string, title: string, html: string, values: (signal: AbortSignal) => AsyncIterable<unknown>): string {
    const id = this.nextId('v');
    const controller = new AbortController();
    this.emit({ kind: 'view', id, who, title, html });
    this.live.set(id, { id, who, title, stop: () => controller.abort() });
    void (async () => {
      try {
        for await (const value of values(controller.signal)) this.emit({ kind: 'view-value', id, value });
        this.emit({ kind: 'view-status', id, status: 'done' });
      } catch (err) {
        // Shown in the view, to the user only.
        this.emit({ kind: 'view-status', id, status: 'error', error: err instanceof Error ? err.message : String(err) });
      } finally {
        this.live.delete(id);
      }
    })();
    return id;
  }

  // ─── The runtime's port ────────────────────────────────────────────────────

  /** How the runtime reaches the user: its prompts come from "system", which only it can use. */
  readonly runtimeUi: RuntimeUi = {
    ask: (approval, signal) =>
      this.prompt('system', approval.text, approval.choices, { ...(approval.detail ? { detail: approval.detail } : {}), ...(signal ? { signal } : {}), voice: approval.voice }),
    show: (title, value, readBy) => this.json(title, value, readBy),
    say: (text) => this.say('system', text),
    log: (who, text) => this.note(who, text),
  };
}
