import type { Labels } from '../policy/labels.ts';
import type { Approval, GateUi } from './ui.ts';

/** What one rule says about handing something over. `refusal`: why, if it isn't. */
export type Verdict =
	| { rule: 'allow' }
	| { rule: 'deny'; refusal: string }
	| {
		rule: 'ask';
		question: Approval;
		refusal: string;
		/** Keeps an "always", and returns what to tell the user. Absent: "always" isn't an answer here. */
		always?: () => string;
	};

export type Check<Item> = (item: Item, labels: Labels) => Verdict;

/** What can be handed something, and may refuse it. */
export interface Receiver<Item, Result> {
	/** In order. Each runs after the one before is settled, so a rule set meanwhile counts. None means it accepts anything. */
	readonly checks: readonly Check<Item>[];
	/** Takes the item with its labels. Only `handOver` calls it. */
	receive(item: Item, labels: Labels): Result;
}

/** Who answers when a rule says to ask. */
export type Asker = Pick<GateUi, 'say'> & { ask(question: Approval): Promise<string> };

/** Where asking would itself tell something, or nobody can answer. */
export const NOBODY: Asker = { ask: async () => 'no', say: () => { } };

export type HandedOver<Result> = { kind: 'accepted'; result: Result } | { kind: 'refused'; reason: string };

/** Gives `item` and its labels to `receiver` together, if every check allows it or the user does. */
export async function handOver<Item, Result>(item: Item, labels: Labels, receiver: Receiver<Item, Result>, asker: Asker): Promise<HandedOver<Result>> {
	for (const check of receiver.checks) {
		const verdict = check(item, labels);
		if (verdict.rule === 'allow') {
			continue;
		}
		if (verdict.rule === 'deny' || !(await approved(verdict, asker))) {
			return { kind: 'refused', reason: verdict.refusal };
		}
	}
	return { kind: 'accepted', result: receiver.receive(item, labels) };
}

/** Anything but an answer the question offered is a no. */
async function approved(verdict: Extract<Verdict, { rule: 'ask' }>, asker: Asker): Promise<boolean> {
	const answer = await asker.ask(verdict.question);
	if (answer === 'always' && verdict.always) {
		asker.say(verdict.always());
		return true;
	}
	return answer === 'once';
}
