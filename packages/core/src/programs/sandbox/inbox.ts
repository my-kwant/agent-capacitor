import type { Observable, Subscription } from 'rxjs';

// Where a pushed stream meets a puller: what a capability has given and the
// program hasn't yet taken. When full, the stream stops and the next read
// fails, since dropping values would hand the program wrong data silently.

/** Enough for a burst; far less than a runaway. */
const INBOX_LIMIT = 1024;

type Waiting = { resolve: (result: IteratorResult<unknown>) => void; reject: (error: unknown) => void };

type Ending =
	| { kind: 'open' }
	| { kind: 'complete' }
	| { kind: 'failed'; error: unknown };

export class Inbox {
	private readonly queued: unknown[] = [];
	private ending: Ending = { kind: 'open' };
	/** The program's read, when it is waiting for a value that hasn't arrived. */
	private waiting: Waiting | undefined;
	private readonly subscription: Subscription;

	/** Subscribes at once: the run starts when the program opens the capability. */
	constructor(values: Observable<unknown>, name: string, limit = INBOX_LIMIT) {
		this.subscription = values.subscribe({
			next: (value) => {
				if (this.waiting) {
					this.answer({ done: false, value });
					return;
				}
				if (this.queued.length >= limit) {
					this.overflow(name, limit);
					return;
				}
				this.queued.push(value);
			},
			error: (error: unknown) => this.end({ kind: 'failed', error }),
			complete: () => this.end({ kind: 'complete' }),
		});
		// It may have ended while subscribing, before there was anything to unsubscribe.
		if (this.ending.kind !== 'open') {
			this.subscription.unsubscribe();
		}
	}

	/** The next value. Waits if none has arrived; fails if the stream did. */
	take(): Promise<IteratorResult<unknown>> {
		if (this.queued.length > 0) {
			return Promise.resolve({ done: false, value: this.queued.shift() });
		}
		if (this.ending.kind === 'failed') {
			return Promise.reject(this.ending.error);
		}
		if (this.ending.kind === 'complete') {
			return Promise.resolve({ done: true, value: undefined });
		}
		return new Promise((resolve, reject) => {
			this.waiting = { resolve, reject };
		});
	}

	/** The program is done with it: the stream stops, and a read still waiting ends. */
	close() {
		this.queued.length = 0;
		this.end({ kind: 'complete' });
	}

	private overflow(name: string, limit: number) {
		this.queued.length = 0;
		const error = new Error(
			`caps/${name} gave values faster than the program read them: ${limit} were waiting. Read it without waiting between values, or reduce it first, e.g. from(x()).pipe(throttleTime(1000)).`,
		);
		this.end({ kind: 'failed', error });
	}

	private end(ending: Ending) {
		if (this.ending.kind !== 'open') {
			return;
		}
		this.ending = ending;
		// Undefined while the constructor is still subscribing: it unsubscribes then.
		this.subscription?.unsubscribe();
		if (ending.kind === 'failed') {
			this.waiting?.reject(ending.error);
		} else {
			this.waiting?.resolve({ done: true, value: undefined });
		}
		this.waiting = undefined;
	}

	private answer(result: IteratorResult<unknown>) {
		const { waiting } = this;
		this.waiting = undefined;
		waiting?.resolve(result);
	}
}
