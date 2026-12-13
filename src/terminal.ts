import { randomBytes } from 'node:crypto';
import type { Surface } from '@ajit/agents';
import type { Choice, RuntimeUi } from '@ajit/core';
import type { Option, PageEvent } from '@ajit/protocol';

// What the page shows: the event log every page replays, open prompts, and
// live views. The runtime and the agents write here through their ports; the
// HTTP layer streams it out and brings answers back.

type Live = { id: string; who: string; title: string; stop: () => void };

/** Which answers a prompt takes. Changes and private data leaving the network need a key or a click. */
type Accepts = 'spoken-or-typed' | 'typed-only';

type OpenPrompt = { accepts: Accepts; close: (answer: string) => void };

/** How an answer arrived: by voice, or by a key or a click. */
type AnswerChannel = 'spoken' | 'typed';

function mayAnswer(prompt: OpenPrompt, channel: AnswerChannel): boolean {
  if (prompt.accepts === 'typed-only') {
    return channel === 'typed';
  }
  return true;
}

type PromptSettings = {
  /** What is being sent or changed, shown with the question. */
  detail?: string;
  /** Aborting it answers "no". */
  signal?: AbortSignal;
  /** Whether a spoken answer may settle it. */
  voice?: boolean;
};

/** Who may speak as what: the runtime's prompts come from "system", and no agent may take these names. */
export const RESERVED_NAMES = new Set(['system', 'user', 'root', 'router']);

export class Terminal implements Surface {
  readonly live = new Map<string, Live>();
  private readonly listeners = new Set<(event: PageEvent) => void>();
  private readonly history: PageEvent[] = [];
  /** Prompts waiting for an answer. Answering or aborting one removes it: a prompt not here is closed. */
  private readonly openPrompts = new Map<string, OpenPrompt>();
  private lastId = 0;

  private nextId(prefix: string) {
    this.lastId += 1;
    return `${prefix}${this.lastId}`;
  }

  // ─── The event log ─────────────────────────────────────────────────────────

  subscribe(listener: (event: PageEvent) => void) {
    // A view whose program has ended would come back empty: its values aren't replayed.
    for (const event of this.history) {
      const isEndedView = event.kind === 'view' && !this.live.has(event.id);
      if (!isEndedView) {
        listener(event);
      }
    }
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event: PageEvent) {
    // Live values aren't replayed to a reloaded page; everything else is.
    if (event.kind !== 'view-value') {
      this.history.push(event);
    }
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  say(who: string, text: string) {
    this.emit({ kind: 'line', who, text });
  }

  note(who: string, text: string, detail?: string) {
    if (detail) {
      this.emit({ kind: 'note', who, text, detail });
    } else {
      this.emit({ kind: 'note', who, text });
    }
  }

  busy(who: string, busy: boolean) {
    this.emit({ kind: 'busy', who, busy });
  }

  /** Shows a value in the JSON view, collapsed when an agent read it too. */
  json(title: string, value: unknown, readBy?: string) {
    const id = this.nextId('j');
    if (readBy) {
      this.emit({ kind: 'json', id, title: `${title} (read by ${readBy})`, value, collapsed: true });
    } else {
      this.emit({ kind: 'json', id, title, value });
    }
  }

  // ─── Prompts ───────────────────────────────────────────────────────────────

  /**
   * Shows a prompt and waits for the user's answer, the id of one option.
   *
   * A prompt is open from when it is shown until the first of these closes it:
   *   - `answer` is called with its id, by a channel it accepts;
   *   - `signal` aborts, which answers "no".
   * Closing removes it from `openPrompts`, tells the page, and resolves the
   * promise. Anything after that finds it gone and does nothing.
   */
  prompt(from: string, text: string, options: Option[], settings: PromptSettings = {}): Promise<string> {
    const { detail, signal, voice = true } = settings;
    // Random, so nobody can answer a prompt by guessing its id.
    const id = `p-${randomBytes(12).toString('base64url')}`;
    const accepts: Accepts = voice ? 'spoken-or-typed' : 'typed-only';

    if (detail) {
      this.emit({ kind: 'prompt', id, from, text, options, voice, detail });
    } else {
      this.emit({ kind: 'prompt', id, from, text, options, voice });
    }

    return new Promise((resolve) => {
      const onAbort = () => close('no');
      const close = (answer: string) => {
        const wasOpen = this.openPrompts.delete(id);
        if (!wasOpen) {
          return;
        }
        signal?.removeEventListener('abort', onAbort);
        this.emit({ kind: 'prompt-done', id, answer });
        resolve(answer);
      };

      this.openPrompts.set(id, { accepts, close });
      if (signal?.aborted) {
        close('no');
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Settles an open prompt. Returns false if it is closed, or doesn't take answers from this channel. */
  answer(id: string, answer: string, spoken = false): boolean {
    const prompt = this.openPrompts.get(id);
    if (!prompt) {
      return false;
    }
    const channel: AnswerChannel = spoken ? 'spoken' : 'typed';
    if (!mayAnswer(prompt, channel)) {
      return false;
    }
    prompt.close(answer);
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
        for await (const value of values(controller.signal)) {
          this.emit({ kind: 'view-value', id, value });
        }
        this.emit({ kind: 'view-status', id, status: 'done' });
      } catch (err) {
        // Shown in the view, to the user only.
        const message = err instanceof Error ? err.message : String(err);
        this.emit({ kind: 'view-status', id, status: 'error', error: message });
      } finally {
        this.live.delete(id);
      }
    })();
    return id;
  }

  // ─── The runtime's port ────────────────────────────────────────────────────

  /** How the runtime reaches the user: its prompts come from "system", which only it can use. */
  readonly runtimeUi: RuntimeUi = {
    ask: (approval, signal) => {
      const settings: PromptSettings = { voice: approval.voice };
      if (approval.detail) {
        settings.detail = approval.detail;
      }
      if (signal) {
        settings.signal = signal;
      }
      return this.prompt('system', approval.text, approval.choices, settings);
    },
    show: (title, value, readBy) => this.json(title, value, readBy),
    say: (text) => this.say('system', text),
    log: (who, text) => this.note(who, text),
  };
}
