import type { Invoker } from '../runs/invoker.ts';
import type { Approval, GateUi } from '../runs/ui.ts';

/** How long a question waits with nobody there. */
export const ANSWER_WITHIN_MS = 24 * 60 * 60 * 1000;

/** Settles questions for something that runs while nobody may be there. */
export type Patience = { ask: Invoker['escalate'] };

/**
 * Puts each question beside the log until it is answered, nobody needs it any
 * more, or its time is up, which counts as a no. One at a time, so a
 * program that asks in a loop can't fill the column.
 */
export function patience(withinMs: number, expired: (question: Approval) => void): Patience {
	let last: Promise<unknown> = Promise.resolve();
	return {
		ask: (question, user, signal) => {
			const answer = last.then(() => askUntil(withinMs, expired, question, user, signal));
			last = answer.catch(() => undefined);
			return answer;
		},
	};
}

async function askUntil(withinMs: number, expired: (question: Approval) => void, question: Approval, user: Pick<GateUi, 'askLater'>, signal?: AbortSignal): Promise<string> {
	if (signal?.aborted) {
		return 'no';
	}
	const tooLate = new AbortController();
	const timer = setTimeout(() => tooLate.abort(), withinMs);
	const stop = signal ? AbortSignal.any([signal, tooLate.signal]) : tooLate.signal;
	try {
		const answer = await user.askLater(question, Date.now() + withinMs, stop);
		if (tooLate.signal.aborted && !signal?.aborted) {
			expired(question);
			return 'no';
		}
		return answer;
	} finally {
		clearTimeout(timer);
	}
}
