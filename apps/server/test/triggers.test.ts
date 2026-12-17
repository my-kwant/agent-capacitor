import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Message, Model, Reply } from '@ajit/agents';
import { loadCaps } from '@ajit/core';
import type { PageEvent } from '@ajit/protocol';
import { createApp } from '../src/app.ts';
import { reply, tool } from './scenarios/harness.ts';

// Attaching through the whole app: an agent's tools, the user's answer, and the commands.

const CAPS = join(import.meta.dirname, 'scenarios', 'caps');
const HOMES = join(import.meta.dirname, '..', '..', '..', '.proto-home', `app-triggers-test-${process.pid}`);
after(() => rm(HOMES, { recursive: true, force: true }));

const BEAT = `import { interval } from 'rxjs';\nexport default () => interval(50);`;
const TELL = `import notify from 'caps/a-jit/notify';\nexport default async () => { await notify({ key: 'beat', title: 'a beat' }); };`;

test('an agent attaches what it wrote, the user is asked, and either can stop it', { timeout: 20_000 }, async () => {
	const steps: Reply[] = [
		tool('write_program', { name: 'beat', source: BEAT }),
		tool('write_program', { name: 'tell', source: TELL }),
		tool('attach', { trigger: 'beat', program: 'tell' }),
		reply('done'),
		tool('detach', {}),
		tool('detach', { id: 't1' }),
		reply('stopped'),
	];
	const results: string[] = [];
	const model: Model = {
		complete: async (_agent, messages: Message[]) => {
			const last = messages.at(-1)!;
			if (last.role === 'tool') {
				results.push(last.content);
			}
			return steps.shift()!;
		},
	};
	const app = createApp(await loadCaps(CAPS), model, { caps: CAPS, homes: HOMES });
	const events: PageEvent[] = [];
	app.terminal.subscribe((event) => {
		events.push(event);
		if (event.kind === 'prompt') {
			setImmediate(() => app.terminal.answer(event.id, 'once'));
		}
	});
	const lastLine = () => events.findLast((event) => event.kind === 'line' && event.who === 'system');
	const said = () => JSON.stringify(lastLine());

	await app.shell.command('/new @helper out');
	await app.shell.command('@helper tell me every beat');
	await app.conversations.idle();
	assert.deepEqual(JSON.parse(results.at(-1)!), { ok: true, id: 't1' });
	assert.equal(events.filter((event) => event.kind === 'prompt').length, 1);

	const notified = () => events.filter((event) => event.kind === 'notification').length;
	while (notified() < 2) {
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	await app.shell.command('/triggers');
	assert.match(said(), /t1 +helper +~\/beat\.ts → ~\/tell\.ts/);

	await app.shell.command('@helper stop it');
	await app.conversations.idle();
	assert.match(results.at(-2)!, /"attached":\[\{"id":"t1"/);
	assert.deepEqual(app.triggers.list(), []);
	await app.shell.command('/triggers');
	assert.match(said(), /Nothing is attached/);
	await app.shell.command('/detach t1');
	assert.match(said(), /nothing is attached as t1/);
});
