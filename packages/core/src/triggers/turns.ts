// One run at a time, as pure functions: what happens to a value that arrives
// while the run before it is still going.
//
//   idle ──arrived──▶ running ──finished, nothing waiting──▶ idle
//                     running ──finished, one waiting──────▶ running

/** What is kept of the values that arrive during a run. */
export type Keep = 'none' | 'all';

/** How many values wait at most. Past it, the newest is skipped. */
export const MAX_WAITING = 20;

export type Turns<Value> =
	| { kind: 'idle'; skipped: number }
	| { kind: 'running'; waiting: readonly Value[]; skipped: number };

/** `start`: the value to run with now, if any. Wrapped, since the value itself may be undefined. */
export type Turn<Value> = { turns: Turns<Value>; start?: { value: Value } };

export const IDLE: Turns<never> = { kind: 'idle', skipped: 0 };

export function arrived<Value>(turns: Turns<Value>, value: Value, keep: Keep): Turn<Value> {
	if (turns.kind === 'idle') {
		return { turns: { kind: 'running', waiting: [], skipped: turns.skipped }, start: { value } };
	}
	if (keep === 'none' || turns.waiting.length >= MAX_WAITING) {
		return { turns: { ...turns, skipped: turns.skipped + 1 } };
	}
	return { turns: { ...turns, waiting: [...turns.waiting, value] } };
}

export function finished<Value>(turns: Turns<Value>): Turn<Value> {
	if (turns.kind === 'idle') {
		return { turns };
	}
	if (turns.waiting.length === 0) {
		return { turns: { kind: 'idle', skipped: turns.skipped } };
	}
	const [value, ...waiting] = turns.waiting as [Value, ...Value[]];
	return { turns: { ...turns, waiting }, start: { value } };
}
