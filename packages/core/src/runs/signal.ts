import { Observable, catchError, concat, defer, map, of } from 'rxjs';
import type { Labels } from '../policy/labels.ts';
import type { Run } from './run.ts';

/**
 * One thing a run says: a value, or how it ended. `labels` is everything the run
 * held by then. An ending has them too, since how a run ends can tell a secret.
 */
export type Signal<Value = unknown> =
	| { kind: 'value'; value: Value; labels: Labels }
	| { kind: 'done'; labels: Labels }
	| { kind: 'failed'; error: unknown; labels: Labels };

/** A run's values as signals. It never errors: a failure is the last signal. One that is unsubscribed from sends no last signal. */
export function signalsOf(values: Observable<unknown>, run: Run): Observable<Signal> {
	const given = values.pipe(map((value): Signal => ({ kind: 'value', value, labels: run.holds })));
	// Deferred, so it has what was read up to the end.
	const done = defer(() => of<Signal>({ kind: 'done', labels: run.holds }));
	return concat(given, done).pipe(
		catchError((error: unknown) => of<Signal>({ kind: 'failed', error, labels: run.holds })),
	);
}

/** The values alone, erroring where the run failed. Drops the labels: only for a reader that may see everything. */
export function withoutLabels(signals: Observable<Signal>): Observable<unknown> {
	return new Observable<unknown>((subscriber) => signals.subscribe((signal) => {
		switch (signal.kind) {
			case 'value':
				return subscriber.next(signal.value);
			case 'failed':
				return subscriber.error(signal.error);
			case 'done':
				return subscriber.complete();
		}
	}));
}
