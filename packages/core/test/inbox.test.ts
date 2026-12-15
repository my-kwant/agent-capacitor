import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Observable, Subject, concat, of, throwError } from 'rxjs';
import { Inbox } from '../src/programs/sandbox/inbox.ts';

// The queue between a pushed stream and a program that pulls: in order,
// bounded, and stopped when the program is done with it.

/** A stream to push into by hand, which says whether anyone is still subscribed. */
function source() {
	const subject = new Subject<unknown>();
	const state = { subscribed: false };
	const values = new Observable<unknown>((subscriber) => {
		state.subscribed = true;
		const inner = subject.subscribe(subscriber);
		return () => {
			state.subscribed = false;
			inner.unsubscribe();
		};
	});
	return { subject, state, values };
}

describe('the inbox', () => {
	test('values come out in the order they arrived, then the end', async () => {
		const inbox = new Inbox(of(1, 2, 3), 'x/y');
		assert.deepEqual(await inbox.take(), { done: false, value: 1 });
		assert.deepEqual(await inbox.take(), { done: false, value: 2 });
		assert.deepEqual(await inbox.take(), { done: false, value: 3 });
		assert.deepEqual(await inbox.take(), { done: true, value: undefined });
	});

	test('a read waits for a value that has not arrived', async () => {
		const { subject, values } = source();
		const inbox = new Inbox(values, 'x/y');
		const reading = inbox.take();
		subject.next('late');
		assert.deepEqual(await reading, { done: false, value: 'late' });
	});

	test('what arrived before a failure is still read, then the failure', async () => {
		const inbox = new Inbox(concat(of(1), throwError(() => new Error('broke'))), 'x/y');
		assert.deepEqual(await inbox.take(), { done: false, value: 1 });
		await assert.rejects(inbox.take(), /broke/);
	});

	test('when full, the stream is stopped and the next read fails, naming the capability', async () => {
		const { subject, state, values } = source();
		const inbox = new Inbox(values, 'live/flood', 3);
		for (let n = 0; n < 3; n++) {
			subject.next(n);
		}
		assert.equal(state.subscribed, true, 'at the bound, still reading');
		subject.next(3);
		assert.equal(state.subscribed, false, 'past it, stopped');
		await assert.rejects(inbox.take(), /caps\/live\/flood gave values faster than the program read them: 3 were waiting/);
	});

	test('a value handed straight to a waiting read does not count against the bound', async () => {
		const { subject, state, values } = source();
		const inbox = new Inbox(values, 'x/y', 1);
		for (let n = 0; n < 5; n++) {
			const reading = inbox.take();
			subject.next(n);
			assert.deepEqual(await reading, { done: false, value: n });
		}
		assert.equal(state.subscribed, true);
	});

	test('closing stops the stream and ends a read that was waiting', async () => {
		const { state, values } = source();
		const inbox = new Inbox(values, 'x/y');
		const reading = inbox.take();
		inbox.close();
		assert.equal(state.subscribed, false);
		assert.deepEqual(await reading, { done: true, value: undefined });
	});
});
