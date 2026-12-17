import { EMPTY, Observable, concat, from, ignoreElements, of } from 'rxjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { PageEvent } from '@ajit/protocol';
import { Labels, type Signal } from '@ajit/core';
import { Terminal } from '../src/terminal.ts';

const given = (value: unknown): Signal => ({ kind: 'value', value, labels: Labels.none });
const DONE: Signal = { kind: 'done', labels: Labels.none };
const ENDED = of(DONE);
const NEVER_ENDS = new Observable<Signal>(() => { });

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
		terminal.startView('a', 'ended', '<p>', ENDED, NO_CALLS);
		terminal.startView('a', 'live', '<p>', concat(of(given(1)), from(held).pipe(ignoreElements())), NO_CALLS);
		await new Promise((resolve) => setTimeout(resolve, 10));
		const titles = events(terminal).flatMap((e) => (e.kind === 'view' ? [e.title] : []));
		assert.deepEqual(titles, ['live']);
		release();
	});

	test('stopping a view unsubscribes from its values, which ends the run', () => {
		const terminal = new Terminal();
		const seen = events(terminal);
		let running = false;
		const values = new Observable<Signal>((subscriber) => {
			running = true;
			subscriber.next(given(1));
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
		const id = terminal.startView('a', 'list', '<p>', ENDED, (name, input) => (asked.push([name, input]), of(given({ price: 3 }), DONE)));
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
		const id = terminal.startView('a', 'live', '<p>', NEVER_ENDS, NO_CALLS);
		terminal.live.get(id)!.stop();
		assert.equal(terminal.viewCall({ action: 'open', view: id, call: 1, name: 'caps/x/y' }), false);
	});

	test('closing a call, or stopping its view, ends what it opened', () => {
		const terminal = new Terminal();
		let open = 0;
		const stream = new Observable<Signal>(() => {
			open++;
			return () => void open--;
		});
		const id = terminal.startView('a', 'live', '<p>', NEVER_ENDS, () => stream);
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
		const id = terminal.startView('a', 'live', '<p>', ENDED, () => NEVER_ENDS);
		for (let call = 1; call <= 17; call++) {
			terminal.viewCall({ action: 'open', view: id, call, name: 'caps/x/y' });
		}
		const refused = seen.filter((e) => e.kind === 'view-call-error');
		assert.equal(refused.length, 1);
		assert.equal(refused[0]!.kind === 'view-call-error' && refused[0]!.call, 17);
	});

	const notifications = (seen: PageEvent[]) => seen.flatMap((e) => (e.kind === 'notification' ? [e] : []));

	test('a notification with a key replaces the last one, and only for the agent that sent it', () => {
		const terminal = new Terminal();
		terminal.gateUi.notify('a', { title: 'first', key: 'k' });
		terminal.gateUi.notify('b', { title: 'other', key: 'k' });
		terminal.gateUi.notify('a', { title: 'second', key: 'k' });
		terminal.gateUi.notify('a', { title: 'no key' });
		terminal.gateUi.notify('a', { title: 'no key' });
		// What a reloaded page gets: oldest first, each once.
		const replayed = notifications(events(terminal)).map(({ from, title, times }) => [from, title, times]);
		assert.deepEqual(replayed, [['b', 'other', 1], ['a', 'second', 2], ['a', 'no key', 1], ['a', 'no key', 1]]);
	});

	test('a dismissed notification is gone from every page, and starts over if sent again', () => {
		const terminal = new Terminal();
		const seen = events(terminal);
		terminal.gateUi.notify('a', { title: 'one', key: 'k' });
		const { id } = notifications(seen)[0]!;
		terminal.dismiss([id, 'no-such-id']);
		assert.deepEqual(seen.at(-1), { kind: 'notifications-gone', ids: [id] });
		assert.deepEqual(events(terminal), []);
		terminal.gateUi.notify('a', { title: 'two', key: 'k' });
		assert.equal(notifications(seen).at(-1)!.times, 1);
	});

	test('only the newest hundred notifications are kept', () => {
		const terminal = new Terminal();
		const seen = events(terminal);
		for (let i = 0; i < 101; i++) {
			terminal.gateUi.notify('a', { title: `n${i}` });
		}
		assert.equal(seen.filter((e) => e.kind === 'notifications-gone').length, 1);
		const kept = notifications(events(terminal));
		assert.deepEqual([kept.length, kept[0]!.title], [100, 'n1']);
	});

	const question = { text: 'restart the NAS?', choices: [{ id: 'once', label: 'yes' }, { id: 'no', label: 'no' }], detail: '{}', voice: false };

	test('a question that can wait stands beside the log, and leaves a note there once answered', async () => {
		const terminal = new Terminal();
		const seen = events(terminal);
		const answer = terminal.gateUi.askLater(question, 5);
		const shown = seen[0]!;
		assert.ok(shown.kind === 'question' && shown.until === 5);
		assert.deepEqual(events(terminal), [shown], 'a reloaded page gets it too');
		assert.equal(terminal.answer(shown.id, 'once', true), false, 'never by voice');
		assert.equal(terminal.answer(shown.id, 'once'), true);
		assert.equal(await answer, 'once');
		assert.deepEqual(events(terminal), [{ kind: 'note', who: 'system', text: 'you answered "yes": restart the NAS?', detail: '{}' }]);
	});

	test('one whose asker gave up is gone from the page', async () => {
		const terminal = new Terminal();
		const seen = events(terminal);
		const controller = new AbortController();
		const answer = terminal.gateUi.askLater(question, 5, controller.signal);
		controller.abort();
		assert.equal(await answer, 'no');
		assert.ok(seen.some((event) => event.kind === 'question-gone'));
		assert.match(JSON.stringify(seen.at(-1)), /no longer asking/);
	});
});
