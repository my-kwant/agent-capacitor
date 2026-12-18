import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Model } from '@ajit/agents';
import { loadCaps } from '@ajit/core';
import { socketPath } from '@ajit/mcp';
import type { PageEvent } from '@ajit/protocol';
import { createApp } from '../src/app.ts';
import { harnessesAt, openToHarnesses } from '../src/harnesses.ts';

// The whole way in, as the user does it: make an open agent on the page, give
// a harness what the page says, and answer its questions on the page.

const CAPS = join(import.meta.dirname, 'scenarios', 'caps');
const HOMES = join(import.meta.dirname, '..', '..', '..', '.proto-home', `harnesses-test-${process.pid}`);
const dir = await mkdtemp(join(tmpdir(), 'ajit-harness-'));
const SOCKET = socketPath(join(dir, 'h.sock'), `ajit-harness-test-${process.pid}`);

const UNREACHED: Model = {
	complete: async () => {
		throw new Error('the model was reached');
	},
};

after(async () => {
	await rm(dir, { recursive: true, force: true });
	await rm(HOMES, { recursive: true, force: true });
});

describe('a harness, from the page to the tool call', () => {
	test('connects with what the page told the user, and its change is asked about on the page', async () => {
		const app = createApp(await loadCaps(CAPS), UNREACHED, { caps: CAPS, homes: HOMES }, undefined, harnessesAt(SOCKET));
		const events: PageEvent[] = [];
		app.terminal.subscribe((event) => void events.push(event));
		const endpoint = await openToHarnesses(SOCKET, app.runtime, app.terminal);

		await app.shell.command('/new @outsider act open');
		const told = events.findLast((event) => event.kind === 'line' && event.text.includes('mcpServers')) as { text: string };
		const config = JSON.parse(told.text.slice(told.text.indexOf('{'), told.text.lastIndexOf('}') + 1)) as { mcpServers: Record<string, { command: string; args: string[] }> };
		const entry = config.mcpServers['a-jit-outsider']!;
		assert.equal(entry.args.at(-1), 'outsider');

		const client = new Client({ name: 'test-harness', version: '0' });
		await client.connect(new StdioClientTransport(entry));
		assert.ok(events.some((event) => event.kind === 'line' && event.text === 'A harness connected as @outsider.'));

		const pending = client.callTool({ name: 'run_program', arguments: { name: 'caps/act/restart' } });
		const question = await new Promise<Extract<PageEvent, { kind: 'prompt' }>>((resolve) => {
			const unsubscribe = app.terminal.subscribe((event) => {
				if (event.kind === 'prompt') {
					unsubscribe();
					resolve(event);
				}
			});
		});
		assert.match(question.text, /^outsider wants to: .*after reading outside text that could have asked for it$/);
		app.terminal.answer(question.id, 'once');
		const result = await pending;
		assert.notEqual(result.isError, true);

		await client.close();
		await endpoint.close();
	});
});
