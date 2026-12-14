import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Message, Model } from '@ajit/agents';
import { loadCaps, memoryStore } from '@ajit/core';
import { createApp } from '../src/app.ts';

// A conversation's history is in the store, not in the server's own maps, so
// a second app on the same store carries it on.

const CAPS = join(import.meta.dirname, 'scenarios', 'caps');
const HOMES = join(import.meta.dirname, '..', '..', '..', '.proto-home', `conversations-test-${process.pid}`);
after(() => rm(HOMES, { recursive: true, force: true }));

/** Answers with how many messages from the user it has seen so far. */
const counting: Model = {
	complete: async (_agent, messages) => {
		const fromUser = messages.filter((message) => message.role === 'user').length;
		return { content: `heard ${fromUser}`, toolCalls: [] };
	},
};

test('what an agent has heard is in the store, survives a new app on it, and goes when it starts fresh', async () => {
	const store = memoryStore();
	const dirs = { caps: CAPS, homes: HOMES };
	const caps = await loadCaps(CAPS);

	const first = createApp(caps, counting, dirs, store);
	await first.shell.command('/new @helper act');
	await first.shell.command('@helper hello');
	await first.conversations.idle();
	const history = store.conversations.get('helper') as Message[];
	assert.equal(history.filter((message) => message.role === 'user').length, 1);

	const second = createApp(caps, counting, dirs, store);
	const said: string[] = [];
	second.terminal.subscribe((event) => {
		if (event.kind === 'line' && event.who === 'helper') {
			said.push(event.text);
		}
	});
	await second.shell.command('@helper again');
	await second.conversations.idle();
	assert.deepEqual(said, ['heard 2']);

	await second.shell.command('/fresh @helper');
	assert.equal(store.conversations.has('helper'), false);
});
