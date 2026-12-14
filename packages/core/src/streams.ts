import { Observable, ReplaySubject, catchError, finalize, map, share, throwError } from 'rxjs';
import type { z } from 'zod';
import type { Invokable, Projection } from './define.ts';
import type { Capability } from './registry.ts';
import { invoke } from './invoke.ts';

export { valuesOf } from './invoke.ts';

// Capabilities as Observables, on the host only: the sandbox bundles invoke.ts
// and never sees RxJS.
//
// The flow:
//   1. `observe` wraps `invoke` in a cold Observable: each subscriber starts
//      its own run, and unsubscribing aborts it.
//   2. `SharedRuns` hands out one shared run per capability and input, for
//      capabilities that change nothing. Three agents watching the same
//      telemetry cause one poll; the last to leave stops it.
//   3. `valuesOf` (in invoke.ts) turns it back into the async iterable the
//      runtime and the sandbox consume, unsubscribing when its signal aborts.

/** Runs `invokable` once per subscriber. Unsubscribing aborts the run. */
export function observe(invokable: Invokable, input: unknown): Observable<unknown> {
	return new Observable<unknown>((subscriber) => {
		const controller = new AbortController();
		const pump = async () => {
			for await (const value of invoke(invokable, input, controller.signal)) {
				subscriber.next(value);
			}
			subscriber.complete();
		};
		pump().catch((error: unknown) => subscriber.error(error));
		return () => controller.abort();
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

	open(cap: Capability, input: unknown): Observable<unknown> {
		const { name, invokable } = cap;
		const key = isShareable(invokable) ? keyOf(name, invokable, input) : undefined;
		if (key === undefined) {
			return observe(invokable, input);
		}
		const running = this.runs.get(key);
		if (running) {
			return running;
		}
		const shared = observe(invokable, input).pipe(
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

/** Only runs that change nothing may be shared: a restart asked for twice must happen twice. */
function isShareable(invokable: Invokable): boolean {
	return invokable.effect === 'none';
}

/**
 * The capability's name and its input as it will see it, so `{}` and its
 * defaults share one run. Undefined if the input doesn't parse: that run then
 * fails on its own, where invoke reports it.
 */
function keyOf(name: string, invokable: Invokable, input: unknown): string | undefined {
	if (!invokable.input) {
		return name;
	}
	const parsed = invokable.input.safeParse(input ?? {});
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
	projection: Projection<z.ZodType>,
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
