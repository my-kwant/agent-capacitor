import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { converse, type Message, type Model, type Reply } from '@ajit/agents';
import { loadCaps } from '@ajit/core';
import { agentOperations } from '@ajit/runtime';
import type { PageEvent } from '@ajit/protocol';
import { createApp } from '../src/app.ts';
import { reply, tool } from './scenarios/harness.ts';

// Asking for part of private data, through the whole app: the agent's tool, the user's answer, and the commands.

const CAPS = join(import.meta.dirname, 'scenarios', 'caps');
const HOMES = join(import.meta.dirname, '..', '..', '..', '.proto-home', `app-declassify-test-${process.pid}`);
after(() => rm(HOMES, { recursive: true, force: true }));

const OVER = `import { z } from 'zod';\nimport type salary from 'caps/secret/salary';\nexport const output = z.object({ over: z.boolean() });\nexport default async ({ yearlyUsd }: z.infer<typeof salary.output>) => ({ over: yearlyUsd > 100_000 });`;
const ASK = { source: 'caps/secret/salary', program: 'over' };

async function setUp(steps: Reply[]) {
	const results: string[] = [];
	const prompts: string[] = [];
	const model: Model = {
		complete: async (_agent, messages: Message[]) => {
			prompts.push(String(messages[0]!.content));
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
			setImmediate(() => app.terminal.answer(event.id, 'always'));
		}
	});
	const asked = () => events.filter((event) => event.kind === 'prompt').length;
	const said = () => JSON.stringify(events.findLast((event) => event.kind === 'line' && event.who === 'system'));
	return { app, model, results, prompts, asked, said };
}

test('an "always" is listed, /reset ends it, and so does a stricter read rule', { timeout: 60_000 }, async () => {
	const askTwice = () => [tool('declassify', ASK), reply('done')];
	const { app, results, asked, said } = await setUp([tool('write_program', { name: 'over', source: OVER }), ...askTwice(), ...askTwice(), ...askTwice(), ...askTwice()]);
	const send = async (line: string) => {
		await app.shell.command(line);
		await app.conversations.idle();
	};
	const listed = /allow read caps\/secret\/salary#~over/;

	await send('/new @helper secret');
	await send('@helper do I earn over 100k?');
	assert.equal(results.at(-1), '{"output":{"over":true}}');
	await send('/agents');
	assert.match(said(), listed);

	await send('@helper and now?');
	assert.equal(asked(), 1);

	await send('/reset @helper caps/secret/salary#~over');
	await send('/agents');
	assert.doesNotMatch(said(), listed);
	await send('@helper and now?');
	assert.equal(asked(), 2);

	for (const line of ['/ask @helper read caps/secret/salary', '/ask @helper read sensitive']) {
		app.agents.get('helper')!.declassifications.add({ source: 'secret/salary', program: 'over', version: 'v', input: 'null' });
		await send(line);
		assert.deepEqual(app.agents.get('helper')!.declassifications.list(), [], line);
	}
});

test('an agent is not told of it when it has nothing private it could ask about', { timeout: 20_000 }, async () => {
	const { app, prompts } = await setUp([reply('hello'), reply('hello'), reply('hello')]);
	const toldAfter = async (...lines: string[]) => {
		for (const line of lines) {
			await app.shell.command(line);
			await app.conversations.idle();
		}
		return /declassify/.test(prompts.at(-1)!);
	};
	assert.equal(await toldAfter('/new @sender out', '@sender hi'), false);
	assert.equal(await toldAfter('/new @helper secret', '@helper hi'), true);
	assert.equal(await toldAfter('/deny @helper read sensitive', '@helper hi'), false);
});

test('an agent is told of it only where it is offered', { timeout: 20_000 }, async () => {
	const { app, model, results, prompts } = await setUp([reply('hello'), tool('declassify', ASK), reply('done')]);
	await app.shell.command('/new @helper secret');
	await app.shell.command('@helper hi');
	await app.conversations.idle();
	assert.match(prompts[0]!, /## Asking for part of private data/);
	await converse(agentOperations(app.gate, app.terminal, app.agents.get('helper')!), app.terminal, model, 'hi');
	assert.doesNotMatch(prompts.at(-1)!, /declassify/);
	assert.match(results.at(-1)!, /Unknown tool/);
});
