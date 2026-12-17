import type { Surface, ViewCall } from '@ajit/agents';
import { SYSTEM, type Approval, type Choice, type Observable, type GateUi, type Notification, type Signal } from '@ajit/core';
import type { Option, PageEvent, ViewCallBody } from '@ajit/protocol';

// What the page shows: the event log every page replays, open prompts, and
// live views. The gate and the agents write here through their ports; the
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

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

type NotificationEvent = Extract<PageEvent, { kind: 'notification' }>;
type QuestionEvent = Extract<PageEvent, { kind: 'question' }>;

type PromptSettings = {
	/** What is being sent or changed, shown with the question. */
	detail?: string;
	/** Aborting it answers "no". */
	signal?: AbortSignal;
	/** Whether a spoken answer may settle it. */
	voice?: boolean;
};

/** Events a reloaded page isn't sent again: a view's values and what its calls gave. */
const NOT_REPLAYED = new Set<PageEvent['kind']>(['view-value', 'view-call-value', 'view-call-end', 'view-call-error']);

/** How many notifications are kept. Past it, the oldest goes. */
const MAX_NOTIFICATIONS = 100;

/** How many calls one view may have open at once: a script in a view can open them in a loop. */
const MAX_OPEN_CALLS = 16;

/** Who may speak as what: the gate's prompts come from "system", and no agent may take these names. */
export const RESERVED_NAMES = new Set([SYSTEM, 'user', 'root', 'router']);

export class Terminal implements Surface {
	readonly live = new Map<string, Live>();
	/** What each view that hasn't been stopped may call, and the calls it has open, by the view's own numbers. */
	private readonly calling = new Map<string, { call: ViewCall; open: Map<number, { unsubscribe(): void }> }>();
	private readonly listeners = new Set<(event: PageEvent) => void>();
	private readonly history: PageEvent[] = [];
	/** The ones not dismissed, by id, oldest first. Kept out of `history`, where each repeat would stay. */
	private readonly notifications = new Map<string, NotificationEvent>();
	/** Questions beside the log, oldest first. Out of `history` too: one that is settled leaves a note there. */
	private readonly questions = new Map<string, QuestionEvent>();
	/** Prompts and questions waiting for an answer. Answering or aborting one removes it: a prompt not here is closed. */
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
		for (const notification of this.notifications.values()) {
			listener(notification);
		}
		for (const question of this.questions.values()) {
			listener(question);
		}
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	emit(event: PageEvent) {
		// Live values, and what a view's calls gave, aren't replayed to a reloaded page; everything else is.
		if (!NOT_REPLAYED.has(event.kind)) {
			this.history.push(event);
		}
		this.send(event);
	}

	private send(event: PageEvent) {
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
		const id = this.nextId('p');
		const accepts: Accepts = voice ? 'spoken-or-typed' : 'typed-only';

		if (detail) {
			this.emit({ kind: 'prompt', id, from, text, options, voice, detail });
		} else {
			this.emit({ kind: 'prompt', id, from, text, options, voice });
		}

		return this.settled(id, accepts, signal, (answer) => this.emit({ kind: 'prompt-done', id, answer }));
	}

	/**
	 * A question from the gate that can wait. It stands beside the log and isn't
	 * in the queue that digits and speech answer, since it can come up at any moment.
	 */
	private async question({ text, choices, detail }: Approval, until: number, signal?: AbortSignal): Promise<string> {
		const id = this.nextId('q');
		const event: QuestionEvent = { kind: 'question', id, text, options: choices, at: Date.now(), until };
		if (detail) {
			event.detail = detail;
		}
		this.questions.set(id, event);
		this.send(event);
		return this.settled(id, 'typed-only', signal, (answer) => {
			this.questions.delete(id);
			this.send({ kind: 'question-gone', id });
			const chosen = choices.find((choice) => choice.id === answer)?.label ?? answer;
			this.note(SYSTEM, signal?.aborted ? `no longer asking: ${text}` : `you answered "${chosen}": ${text}`, detail);
		});
	}

	/** Resolves with the answer once `answer` or `signal` closes it. `closed` tells the page, once. */
	private settled(id: string, accepts: Accepts, signal: AbortSignal | undefined, closed: (answer: string) => void): Promise<string> {
		return new Promise((resolve) => {
			const onAbort = () => close('no');
			const close = (answer: string) => {
				const wasOpen = this.openPrompts.delete(id);
				if (!wasOpen) {
					return;
				}
				signal?.removeEventListener('abort', onAbort);
				closed(answer);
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

	// ─── Notifications ─────────────────────────────────────────────────────────

	/** One with a key replaces the last its sender sent with it, as the newest. */
	private notify(from: string, { title, body, key }: Notification) {
		// As JSON, so one agent's key can't be made to match another's.
		const id = key === undefined ? this.nextId('n') : JSON.stringify([from, key]);
		const times = (this.notifications.get(id)?.times ?? 0) + 1;
		const event: NotificationEvent = { kind: 'notification', id, from, title, at: Date.now(), times };
		if (body !== undefined) {
			event.body = body;
		}
		this.notifications.delete(id);
		this.notifications.set(id, event);
		this.send(event);
		const tooMany = this.notifications.size - MAX_NOTIFICATIONS;
		if (tooMany > 0) {
			this.dismiss([...this.notifications.keys()].slice(0, tooMany));
		}
	}

	/** Takes them off every page. One sent again later starts over. */
	dismiss(ids: readonly string[]) {
		const gone = ids.filter((id) => this.notifications.delete(id));
		if (gone.length > 0) {
			this.send({ kind: 'notifications-gone', ids: gone });
		}
	}

	// ─── Views ─────────────────────────────────────────────────────────────────

	/** A view is a sink: it subscribes to its run, and stopping it unsubscribes, which ends the run. The user may see anything, so the labels aren't looked at. */
	startView(who: string, title: string, html: string, signals: Observable<Signal>, call: ViewCall): string {
		const id = this.nextId('v');
		this.emit({ kind: 'view', id, who, title, html });
		this.calling.set(id, { call, open: new Map() });
		const ended = (status: 'done' | 'error', error?: string) => {
			this.live.delete(id);
			this.emit(error === undefined ? { kind: 'view-status', id, status } : { kind: 'view-status', id, status, error });
		};
		// Listed before subscribing: a run that ends at once takes itself off the list.
		let reading: { unsubscribe(): void } | undefined;
		this.live.set(id, { id, who, title, stop: () => {
			reading?.unsubscribe();
			this.stopCalls(id);
			ended('done');
		} });
		reading = signals.subscribe((signal) => {
			switch (signal.kind) {
				case 'value':
					return this.emit({ kind: 'view-value', id, value: signal.value });
				case 'failed':
					// Shown in the view, to the user only.
					return ended('error', errorText(signal.error));
				case 'done':
					return ended('done');
			}
		});
		return id;
	}

	/**
	 * A view opens a call or closes one. A view whose values have ended can
	 * still call (a list with a button on each row); one that was stopped
	 * can't. False if there is no such view.
	 */
	viewCall(body: ViewCallBody): boolean {
		const calls = this.calling.get(body.view);
		if (!calls) {
			return false;
		}
		const { view: id, call } = body;
		if (body.action === 'close') {
			calls.open.get(call)?.unsubscribe();
			calls.open.delete(call);
			return true;
		}
		if (calls.open.has(call)) {
			return true;
		}
		if (calls.open.size >= MAX_OPEN_CALLS) {
			this.emit({ kind: 'view-call-error', id, call, error: `A view can have ${MAX_OPEN_CALLS} calls open at once.` });
			return true;
		}
		const ended = (event: PageEvent) => {
			calls.open.delete(call);
			this.emit(event);
		};
		// Held before subscribing: a call that ends at once takes itself out.
		const closed = { unsubscribe() { } };
		calls.open.set(call, closed);
		const reading = calls.call(body.name, body.input).subscribe((signal) => {
			switch (signal.kind) {
				case 'value':
					return this.emit({ kind: 'view-call-value', id, call, value: signal.value });
				case 'failed':
					return ended({ kind: 'view-call-error', id, call, error: errorText(signal.error) });
				case 'done':
					return ended({ kind: 'view-call-end', id, call });
			}
		});
		if (calls.open.get(call) === closed) {
			calls.open.set(call, reading);
		}
		return true;
	}

	/** Closes everything a view has open and stops answering it. True if there was such a view. */
	stopCalls(id: string): boolean {
		const calls = this.calling.get(id);
		if (!calls) {
			return false;
		}
		for (const reading of calls.open.values()) {
			reading.unsubscribe();
		}
		return this.calling.delete(id);
	}

	// ─── The gate's port ───────────────────────────────────────────────────────

	/** How the gate and the sinks reach the user: its prompts come from "system", which only it can use. */
	readonly gateUi: GateUi = {
		ask: (approval, signal) => {
			const settings: PromptSettings = { voice: approval.voice };
			if (approval.detail) {
				settings.detail = approval.detail;
			}
			if (signal) {
				settings.signal = signal;
			}
			return this.prompt(SYSTEM, approval.text, approval.choices, settings);
		},
		askLater: (approval, until, signal) => this.question(approval, until, signal),
		show: (title, value, readBy) => this.json(title, value, readBy),
		say: (text) => this.say('system', text),
		log: (who, text, detail) => this.note(who, text, detail),
		notify: (sender, notification) => this.notify(sender, notification),
	};
}
