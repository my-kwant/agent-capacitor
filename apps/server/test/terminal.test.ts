import { EMPTY, Observable, concat, from, of } from 'rxjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { PageEvent } from '@ajit/protocol';
import { Terminal } from '../src/terminal.ts';

/** A view that calls nothing. */
const NO_CALLS = () => EMPTY;

const events = (terminal: Terminal) => {
	const seen: PageEvent[] = [];
	terminal.subscribe((event) => seen.push(event));
	return seen;
};

describe('terminal', () => {
	test('the gate asks as "system"; a spoken answer is refused where it needs a key', async () => {
		const terminal = new Terminal();
		const seen = events(terminal);
		const answer = terminal.gateUi.ask({ text: 'restart?', choices: [{ id: 'once', label: 'yes' }], voice: false });
		const prompt = seen.find((e) => e.kind === 'prompt')!;
		assert.equal(prompt.kind === 'prompt' && prompt.from, 'system');
		assert.equal(terminal.answer(prompt.kind === 'prompt' ? prompt.id : '', 'once', true), false);
		assert.equal(terminal.answer(prompt.kind === 'prompt' ? prompt.id : '', 'once'), true);
		assert.equal(await answer, 'once');
	});

	test('an aborted run answers its open prompt "no"', async () => {
		const terminal = new Terminal();
		const controller = new AbortController();
		const answer = terminal.gateUi.ask({ text: 'send?', choices: [], voice: false }, controller.signal);
		controller.abort();
		assert.equal(await answer, 'no');
	});

	test('a reloaded page gets live views back, but not ended ones', async () => {
		const terminal = new Terminal();
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		terminal.startView('a', 'ended', '<p>', EMPTY, NO_CALLS);
		terminal.startView('a', 'live', '<p>', concat(of(1), from(held)), NO_CALLS);
		await new Promise((resolve) => setTimeout(resolve, 10));
		const titles = events(terminal).flatMap((e) => (e.kind === 'view' ? [e.title] : []));
		assert.deepEqual(titles, ['live']);
		release();
	});

	test('stopping a view unsubscribes from its values, which ends the run', () => {
		const terminal = new Terminal();
		const seen = events(terminal);
		let running = false;
		const values = new Observable<unknown>((subscriber) => {
			running = true;
			subscriber.next(1);
			return () => {
				running = false;
			};
		});
		const id = terminal.startView('a', 'live', '<p>', values, NO_CALLS);
		assert.equal(running, true);
		terminal.live.get(id)!.stop();
		assert.equal(running, false);
		assert.equal(terminal.live.has(id), false);
		assert.deepEqual(seen.filter((e) => e.kind === 'view-status'), [{ kind: 'view-status', id, status: 'done' }]);
	});

	test('output an agent read is marked and collapsed', () => {
		const terminal = new Terminal();
		const seen = events(terminal);
		terminal.gateUi.show('caps/x/y', { a: 1 }, 'finn');
		assert.deepEqual(seen.at(-1), { kind: 'json', id: 'j1', title: 'caps/x/y (read by finn)', value: { a: 1 }, collapsed: true });
	});

	test("a view's call reaches it as events, and outlives the view's own values", async () => {
		const terminal = new Terminal();
		const seen = events(terminal);
		const asked: unknown[] = [];
		const id = terminal.startView('a', 'list', '<p>', EMPTY, (name, input) => (asked.push([name, input]), of({ price: 3 })));
		assert.equal(terminal.live.has(id), false, 'its values have ended');
		assert.equal(terminal.viewCall({ action: 'open', view: id, call: 7, name: 'caps/x/quote', input: { symbol: 'A' } }), true);
		assert.deepEqual(asked, [['caps/x/quote', { symbol: 'A' }]]);
		const results = seen.filter((e) => e.kind === 'view-call-value' || e.kind === 'view-call-end');
		assert.deepEqual(results, [
			{ kind: 'view-call-value', id, call: 7, value: { price: 3 } },
			{ kind: 'view-call-end', id, call: 7 },
		]);
		// What a call gave is not replayed to a reloaded page.
		assert.equal(events(terminal).some((e) => e.kind === 'view-call-value'), false);
	});

	test('a call to a view that does not exist, or was stopped, is refused', () => {
		const terminal = new Terminal();
		assert.equal(terminal.viewCall({ action: 'open', view: 'v99', call: 1, name: 'caps/x/y' }), false);
		const id = terminal.startView('a', 'live', '<p>', new Observable<unknown>(() => { }), NO_CALLS);
		terminal.live.get(id)!.stop();
		assert.equal(terminal.viewCall({ action: 'open', view: id, call: 1, name: 'caps/x/y' }), false);
	});

	test('closing a call, or stopping its view, ends what it opened', () => {
		const terminal = new Terminal();
		let open = 0;
		const stream = new Observable<unknown>(() => {
			open++;
			return () => void open--;
		});
		const id = terminal.startView('a', 'live', '<p>', new Observable<unknown>(() => { }), () => stream);
		terminal.viewCall({ action: 'open', view: id, call: 1, name: 'caps/x/y' });
		terminal.viewCall({ action: 'open', view: id, call: 2, name: 'caps/x/y' });
		assert.equal(open, 2);
		terminal.viewCall({ action: 'close', view: id, call: 1 });
		assert.equal(open, 1);
		terminal.live.get(id)!.stop();
		assert.equal(open, 0);
	});

	test('a view can hold only so many calls open at once', () => {
		const terminal = new Terminal();
		const seen = events(terminal);
		const id = terminal.startView('a', 'live', '<p>', EMPTY, () => new Observable<unknown>(() => { }));
		for (let call = 1; call <= 17; call++) {
			terminal.viewCall({ action: 'open', view: id, call, name: 'caps/x/y' });
		}
		const refused = seen.filter((e) => e.kind === 'view-call-error');
		assert.equal(refused.length, 1);
		assert.equal(refused[0]!.kind === 'view-call-error' && refused[0]!.call, 17);
	});
});
