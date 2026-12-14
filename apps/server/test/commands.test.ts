import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { configure, loadCaps } from '@ajit/core';
import type { PageEvent } from '@ajit/protocol';
import { createApp } from '../src/app.ts';
import type { Model } from '@ajit/agents';

// The shell refers to an agent only as "@<agent>": a bare name is a message,
// or a usage line, never a command on that agent.

const CAPS = join(import.meta.dirname, 'scenarios', 'caps');
const HOMES = join(import.meta.dirname, '..', '..', '..', '.proto-home', `commands-test-${process.pid}`);

/** A model that must not be reached: every line here is a command or refused. */
const UNREACHED: Model = {
	complete: async () => {
		throw new Error('the model was reached');
	},
};

async function shell() {
	configure({ caps: CAPS, homes: HOMES });
	const app = createApp(await loadCaps(CAPS), UNREACHED);
	const lines: string[] = [];
	app.terminal.subscribe((event: PageEvent) => {
		if (event.kind === 'line' && event.who === 'system') {
			lines.push(event.text);
		}
	});
	await app.shell.command('create agent helper act');
	return { ...app, lines };
}

describe('agents are referred to with @', () => {
	test('policy @<agent> sets a rule; a bare name is a message, not a command', async () => {
		const { shell: commands, runtime, conversations, lines } = await shell();
		await commands.command('policy @helper mutating allow');
		assert.equal(runtime.agents.get('helper')!.policy.mutating, 'allow');

		let routed = '';
		conversations.route = async (text: string) => {
			routed = text;
		};
		await commands.command('policy helper mutating ask');
		assert.equal(runtime.agents.get('helper')!.policy.mutating, 'allow', 'a bare name changed the policy');
		assert.equal(routed, 'policy helper mutating ask');
		assert.ok(lines.length > 0);
	});

	test('policy alone shows its usage, with @', async () => {
		const { shell: commands, lines } = await shell();
		await commands.command('policy');
		assert.match(lines.at(-1)!, /^Usage: policy @<agent>/);
	});

	test('fresh @<agent> starts over; fresh with a bare word is a message', async () => {
		const { shell: commands, conversations, lines } = await shell();
		await commands.command('fresh @helper');
		assert.match(lines.at(-1)!, /^helper starts fresh/);

		let routed = '';
		conversations.route = async (text: string) => {
			routed = text;
		};
		await commands.command('fresh helper');
		assert.equal(routed, 'fresh helper');
	});

	test('run @<agent>/<program> is a command; run <agent>/<program> is not', async () => {
		const { shell: commands, conversations, lines } = await shell();
		await commands.command('run @helper/missing');
		assert.match(lines.at(-1)!, /^run: /);

		let routed = '';
		conversations.route = async (text: string) => {
			routed = text;
		};
		await commands.command('run helper/missing');
		assert.equal(routed, 'run helper/missing');
	});
});
