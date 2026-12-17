import type { Subscription } from 'rxjs';
import type { Gives } from '../capability/define.ts';
import type { Labels } from '../policy/labels.ts';
import type { Shape } from '../programs/sandbox/quickjs.ts';
import { Deadline } from './deadline.ts';
import type { Gate, Invokable, RunTarget } from './gate.ts';
import type { Invoker } from './invoker.ts';
import { Run } from './run.ts';

/** Milliseconds. `one`: how long to wait for a value. `many`: how long to keep sampling after a stream's first. */
export type Limit = number | { one: number; many: number };

export type CollectRequest = RunTarget & {
	/** Stop after this many values. */
	maxValues?: number;
	limit?: Limit;
};

export type Ending =
	/** It gave every value it had, or as many as were asked for. */
	| { kind: 'complete' }
	/** `values` holds what it gave before its time ran out. */
	| { kind: 'timed-out' }
	/** Whoever asked for it stopped it. */
	| { kind: 'stopped' }
	/** Not rethrown, so the caller decides who may see the error. */
	| { kind: 'failed'; error: unknown };

export type CollectResult = {
	values: unknown[];
	/** A stream that ended empty is still "many"; "none" has no values by design. */
	gives: Gives;
	/** What it read. What it started with, whoever started it holds already. */
	read: Labels;
	ending: Ending;
	/** The schemas the run declares, as zod source, once it has started. */
	schema: string | undefined;
	/** The time limit it ran under, in milliseconds. */
	limit: number;
};

/** Gathers a run's values until it ends, gives `maxValues`, or runs out of time. Never throws. */
export function collect(gate: Gate, request: CollectRequest): Promise<CollectResult> {
	return gather(gate.resolve(request.who, request.owner, request.name), request);
}

export type GatherRequest = {
	who: Invoker;
	input?: unknown;
	maxValues?: number;
	limit?: Limit;
	/** Aborting it ends the run. */
	stop?: AbortSignal;
};

/** The same, for something already resolved. */
export function gather(invokable: Invokable, request: GatherRequest): Promise<CollectResult> {
	const { maxValues = 10, limit = 4000, stop } = request;
	const limits = typeof limit === 'number' ? { one: limit, many: limit } : limit;
	const values: unknown[] = [];
	let shape: Shape | undefined;

	return new Promise((resolve) => {
		let reading: Subscription | undefined;
		let ended = false;
		const onStop = () => end({ kind: 'stopped' });
		const end = (ending: Ending) => {
			if (ended) {
				return;
			}
			ended = true;
			deadline.stop();
			stop?.removeEventListener('abort', onStop);
			reading?.unsubscribe();
			resolve({ values, gives: givesOf(shape, values, ending), read: run.read, ending, schema: shape?.schema, limit: deadline.limitMs });
		};
		const deadline = new Deadline(limits.one, () => end({ kind: 'timed-out' }));
		const run = Run.startedBy(request.who, (waiting) => deadline.pauseWhile(waiting));

		const opened = invokable.open(request.input, run);
		void opened.started.then((startedShape) => {
			shape = startedShape;
		});

		deadline.start();
		const take = (value: unknown) => {
			values.push(value);
			if (values.length >= maxValues) {
				return end({ kind: 'complete' });
			}
			if (values.length === 1 && shape?.gives === 'many') {
				deadline.leave(limits.many);
			}
		};
		reading = opened.signals.subscribe((signal) => {
			if (ended) {
				return;
			}
			switch (signal.kind) {
				case 'value':
					return take(signal.value);
				case 'failed':
					return end({ kind: 'failed', error: signal.error });
				case 'done':
					return end({ kind: 'complete' });
			}
		});
		stop?.addEventListener('abort', onStop, { once: true });
		// It may have ended while subscribing, before there was anything to unsubscribe.
		if (ended) {
			reading.unsubscribe();
		}
	});
}

/** A capability says before it runs, and a stream when it starts. Otherwise, ending well without a value means none. */
function givesOf(shape: Shape | undefined, values: unknown[], ending: Ending): Gives {
	if (shape?.gives === 'many' || shape?.gives === 'none') {
		return shape.gives;
	}
	if (values.length === 0 && ending.kind === 'complete') {
		return 'none';
	}
	return 'one';
}
