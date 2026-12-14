import { EMPTY, Observable, concat, from, of } from 'rxjs';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { PageEvent } from '@ajit/protocol';
import { Terminal } from '../src/terminal.ts';

const events = (terminal: Terminal) => {
	const seen: PageEvent[] = [];
	terminal.subscribe((event) => seen.push(event));
	return seen;
};

describe('terminal', () => {
	test('the runtime asks as "system"; a spoken answer is refused where it needs a key', async () => {
		const terminal = new Terminal();
		const seen = events(terminal);
		const answer = terminal.runtimeUi.ask({ text: 'restart?', choices: [{ id: 'once', label: 'yes' }], voice: false });
		const prompt = seen.find((e) => e.kind === 'prompt')!;
		assert.equal(prompt.kind === 'prompt' && prompt.from, 'system');
		assert.equal(terminal.answer(prompt.kind === 'prompt' ? prompt.id : '', 'once', true), false);
		assert.equal(terminal.answer(prompt.kind === 'prompt' ? prompt.id : '', 'once'), true);
		assert.equal(await answer, 'once');
	});

	test('an aborted run answers its open prompt "no"', async () => {
		const terminal = new Terminal();
		const controller = new AbortController();
		const answer = terminal.runtimeUi.ask({ text: 'send?', choices: [], voice: false }, controller.signal);
		controller.abort();
		assert.equal(await answer, 'no');
	});

	test('a reloaded page gets live views back, but not ended ones', async () => {
		const terminal = new Terminal();
		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		terminal.startView('a', 'ended', '<p>', EMPTY);
		terminal.startView('a', 'live', '<p>', concat(of(1), from(held)));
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
		const id = terminal.startView('a', 'live', '<p>', values);
		assert.equal(running, true);
		terminal.live.get(id)!.stop();
		assert.equal(running, false);
		assert.equal(terminal.live.has(id), false);
		assert.deepEqual(seen.filter((e) => e.kind === 'view-status'), [{ kind: 'view-status', id, status: 'done' }]);
	});

	test('output an agent read is marked and collapsed', () => {
		const terminal = new Terminal();
		const seen = events(terminal);
		terminal.runtimeUi.show('caps/x/y', { a: 1 }, 'finn');
		assert.deepEqual(seen.at(-1), { kind: 'json', id: 'j1', title: 'caps/x/y (read by finn)', value: { a: 1 }, collapsed: true });
	});
});
