import { Observable, ReplaySubject, catchError, finalize, map, share, throwError, type Subscription } from 'rxjs';
import type { Capability } from './define.ts';
import type { CatalogueEntry } from './registry.ts';
import { invoke } from './invoke.ts';

// Streams on the host are Observables, from a capability's run to the sink
// that reads it. The sandbox bundles invoke.ts and never sees this file.
//
// The flow:
//   1. `fromRun` wraps something that runs with a signal (a capability's
//      `run`, a program in the sandbox) in a cold Observable: each subscriber
//      starts its own run, and unsubscribing aborts it. This is the one place
//      an async iterable becomes an Observable.
//   2. `SharedRuns` hands out one shared run per capability and input, for
//      capabilities that change nothing. Three agents watching the same
//      telemetry cause one poll; the last to leave stops it.
//   3. Sinks subscribe: `collect`, a view, and the Inbox that feeds a program
//      in the sandbox (sandbox/inbox.ts), the one place an Observable is pulled.

/** A cold Observable over `run`: each subscriber starts one, and unsubscribing aborts its signal. */
export function fromRun(run: (signal: AbortSignal) => AsyncIterable<unknown>): Observable<unknown> {
	return new Observable<unknown>((subscriber) => {
		const controller = new AbortController();
		const pump = async () => {
			for await (const value of run(controller.signal)) {
				subscriber.next(value);
			}
			subscriber.complete();
		};
		pump().catch((error: unknown) => subscriber.error(error));
		return () => controller.abort();
	});
}

/** Runs `capability` once per subscriber. Unsubscribing aborts the run. */
export function observe(capability: Capability, input: unknown): Observable<unknown> {
	return fromRun((signal) => invoke(capability, input, signal));
}

/**
 * An Observable that isn't known until something has been waited for, such
 * as the user's answer. `signal` aborts when the subscriber leaves, whether
 * it is still waiting or already reading.
 */
export function fromLater(later: (signal: AbortSignal) => Promise<Observable<unknown>>): Observable<unknown> {
	return new Observable<unknown>((subscriber) => {
		const controller = new AbortController();
		let reading: Subscription | undefined;
		later(controller.signal).then(
			(values) => {
				if (!controller.signal.aborted) {
					reading = values.subscribe(subscriber);
				}
			},
			(error: unknown) => subscriber.error(error),
		);
		return () => {
			controller.abort();
			reading?.unsubscribe();
		};
	});
}

/**
 * One run per capability and input, shared by everyone reading it. A late
 * subscriber first gets the latest value. A run ends when it completes,
 * fails, or its last subscriber leaves; the next subscriber starts a new one.
 */
export class SharedRuns {
	private readonly runs = new Map<string, Observable<unknown>>();

	/** How many shared runs are going: for tests and benchmarks. */
	get size(): number {
		return this.runs.size;
	}

	open(entry: CatalogueEntry, input: unknown): Observable<unknown> {
		const { name, capability } = entry;
		const key = isShareable(capability) ? keyOf(name, capability, input) : undefined;
		if (key === undefined) {
			return observe(capability, input);
		}
		const running = this.runs.get(key);
		if (running) {
			return running;
		}
		const shared = observe(capability, input).pipe(
			finalize(() => this.runs.delete(key)),
			share({
				connector: () => new ReplaySubject<unknown>(1),
				resetOnError: true,
				resetOnComplete: true,
				resetOnRefCountZero: true,
			}),
		);
		this.runs.set(key, shared);
		return shared;
	}
}

/**
 * Only runs that change nothing and give something may be shared: a restart
 * asked for twice must happen twice, and so must anything done for its own sake.
 */
function isShareable(capability: Capability): boolean {
	return capability.effect === 'none' && capability.gives !== 'none';
}

/**
 * The capability's name and its input as it will see it, so `{}` and its
 * defaults share one run. Undefined if the input doesn't parse: that run then
 * fails on its own, where invoke reports it.
 */
function keyOf(name: string, capability: Capability, input: unknown): string | undefined {
	if (!capability.input) {
		return name;
	}
	const parsed = capability.input.safeParse(input ?? {});
	if (!parsed.success) {
		return undefined;
	}
	return `${name} ${stableJson(parsed.data)}`;
}

/** JSON with object keys sorted, so equal inputs give equal keys. */
function stableJson(value: unknown): string {
	return JSON.stringify(value, (_key, inner: unknown) => {
		if (inner === null || typeof inner !== 'object' || Array.isArray(inner)) {
			return inner;
		}
		const sorted: Record<string, unknown> = {};
		for (const key of Object.keys(inner).sort()) {
			sorted[key] = (inner as Record<string, unknown>)[key];
		}
		return sorted;
	});
}

/**
 * A run seen through a projection: each value transformed, then checked
 * against the projection's own output. `hideErrors` replaces any error with
 * `hidden`, for a projection that may be read where its capability may not:
 * an error from the run or the transform could carry the private values.
 */
export function project(
	values: Observable<unknown>,
	projection: Capability['projections'][string],
	errors: { kind: 'shown' } | { kind: 'hidden'; replacement: () => Error; report: (error: unknown) => void },
): Observable<unknown> {
	const projected = values.pipe(map((value) => projection.output.parse(projection.transform(value))));
	if (errors.kind === 'shown') {
		return projected;
	}
	return projected.pipe(
		catchError((error: unknown) => {
			errors.report(error);
			return throwError(errors.replacement);
		}),
	);
}
