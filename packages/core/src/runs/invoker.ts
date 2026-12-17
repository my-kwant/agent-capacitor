import type { Grant } from '../policy/grants.ts';
import type { Principal } from '../policy/principal.ts';
import { Labels } from '../policy/labels.ts';
import type { Asker } from './receiver.ts';
import type { Approval, GateUi } from './ui.ts';

/**
 * What can start a run, under its principal's reach and rules: a conversation,
 * a view, the user, or a run itself when its program calls something.
 */
export interface Invoker extends Principal {
	/** Who its notifications are from: the agent it acts for, or the user. */
	readonly sender: string;
	/** What it holds now. A run it starts keeps this. */
	readonly holds: Labels;
	/** What the user allowed it ahead. None for one whose user is there to ask. */
	readonly grants: readonly Grant[];
	/**
	 * Settles a question a rule raised about one of its calls, with the id of a
	 * choice. It decides who is asked and when, not what is asked. An aborted
	 * `signal` means nobody needs the answer any more.
	 */
	escalate(question: Approval, user: Pick<GateUi, 'ask' | 'askLater'>, signal?: AbortSignal): Promise<string>;
}

/** Answers for `invoker` when something is handed over. */
export function askerFor(invoker: Invoker, ui: GateUi, signal?: AbortSignal): Asker {
	return {
		ask: (question) => invoker.escalate(question, ui, signal),
		say: (text) => ui.say(text),
	};
}

/** For an invoker whose user is there to answer. */
export const askTheUser: Invoker['escalate'] = (question, user, signal) => user.ask(question, signal);

/** The user: reaches and reads everything, but still confirms a change, since a command can be mistyped. */
export const USER: Invoker = {
	name: 'root',
	sender: 'root',
	reaches: () => true,
	ruleFor: (_subjectName, action) => (action === 'read' ? 'allow' : 'ask'),
	holds: Labels.none,
	grants: [],
	rules: undefined,
	escalate: askTheUser,
};
