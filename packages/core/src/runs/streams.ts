import { Observable, catchError, map, throwError, type Subscription } from 'rxjs';
import type { Capability } from '../capability/define.ts';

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

/** An Observable known only after a wait, such as the user's answer. Unsubscribing aborts the wait too. */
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

/** `hidden`: the reader gets `replacement`, since the real error could carry private values. */
export type ProjectionErrors =
	| { kind: 'shown' }
	| { kind: 'hidden'; replacement: () => Error; report: (error: unknown) => void };

/** Each value transformed, then checked against the projection's own output. */
export function project(values: Observable<unknown>, projection: Capability['projections'][string], errors: ProjectionErrors): Observable<unknown> {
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
