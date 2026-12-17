import type { Notification } from '../capability/built-in/notify.ts';

// How a run reaches the user. What it looks like is the app's business.

/** Who the runtime's own words are from. No agent may take this name. */
export const SYSTEM = 'system';

export type Choice = { id: string; label: string };

/** A question about a call or a read. */
export type Approval = {
	text: string;
	choices: Choice[];
	/** What is being sent or changed, shown with the question. */
	detail?: string;
	/** Whether a spoken answer may settle it. */
	voice: boolean;
};

export type GateUi = {
	/** Resolves with the id of the chosen choice. An aborted `signal` answers "no". */
	ask(approval: Approval, signal?: AbortSignal): Promise<string>;
	/** The same, for when nobody may be there: it waits out of the way until `until`, in milliseconds, when its asker aborts `signal`. */
	askLater(approval: Approval, until: number, signal?: AbortSignal): Promise<string>;
	/** Shows an output to the user. `readBy` names the agent that received it too. */
	show(title: string, value: unknown, readBy?: string): void;
	/** Says something the user should know, such as a policy change. */
	say(text: string): void;
	/** A note beside `who`'s lines, never shown to the agent. `detail` unfolds under it. */
	log(who: string, text: string, detail?: string): void;
	/** A notification from `sender`: an agent, or `SYSTEM`. One with the same `key` replaces its last. */
	notify(sender: string, notification: Notification): void;
};

/** Nobody is there: sees nothing and refuses every request. For evals and tests. */
export const HEADLESS: GateUi = {
	ask: async () => 'no',
	askLater: async () => 'no',
	show: () => { },
	say: () => { },
	log: () => { },
	notify: () => { },
};

/** Wraps a wait on the user, so a run's time limit stops counting meanwhile. */
export type Hold = <T>(waiting: Promise<T>) => Promise<T>;
