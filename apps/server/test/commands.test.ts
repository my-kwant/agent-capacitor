import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { Model } from '@ajit/agents';
import { loadCaps } from '@ajit/core';
import type { PageEvent } from '@ajit/protocol';
import { createApp } from '../src/app.ts';

// The shell tells a line's kind by its first character: "/" is a command,
// "@" addresses an agent, and anything else is a message. No word is a
// command by itself, so no ordinary sentence can be mistaken for one.

const CAPS = join(import.meta.dirname, 'scenarios', 'caps');
const HOMES = join(import.meta.dirname, '..', '..', '..', '.proto-home', `commands-test-${process.pid}`);

/** A model that must not be reached: every line here is a command or refused. */
const UNREACHED: Model = {
	complete: async () => {
		throw new Error('the model was reached');
	},
};

/** An app with one agent, its system lines, and the messages that were routed instead of run. */
async function shell() {
	const app = createApp(await loadCaps(CAPS), UNREACHED, { caps: CAPS, homes: HOMES });
	const lines: string[] = [];
	const routed: string[] = [];
	app.terminal.subscribe((event: PageEvent) => {
		if (event.kind === 'line' && event.who === 'system') {
			lines.push(event.text);
		}
	});
	app.conversations.route = async (text: string) => {
		routed.push(text);
	};
	await app.shell.command('/new @helper act,secret,out');
	const helper = app.agents.get('helper')!;
	return { ...app, lines, routed, helper, type: (line: string) => app.shell.command(line) };
}

describe('lines', () => {
	test('a line without "/" is a message, whatever its first word', async () => {
		const { type, routed, lines } = await shell();
		const before = lines.length;
		for (const line of ['kill the lights', 'clear the cache on my NAS', 'fresh ideas for dinner', 'policy helper mutating allow', 'help', 'run helper/total', 'ls /caps']) {
			await type(line);
		}
		assert.equal(routed.length, 7);
		assert.equal(lines.length, before, 'no command answered');
	});

	test('an unknown command says so, and is not sent to an agent', async () => {
		const { type, routed, lines } = await shell();
		await type('/frobnicate now');
		assert.match(lines.at(-1)!, /^No command "\/frobnicate"/);
		assert.deepEqual(routed, []);
	});
});

describe('agents', () => {
	test('/new takes @<agent>, and refuses a bare name', async () => {
		const { type, agents, lines } = await shell();
		await type('/new second act');
		assert.equal(agents.has('second'), false);
		assert.match(lines.at(-1)!, /^Usage: \/new @<agent>/);
		await type('/new @second act');
		assert.equal(agents.has('second'), true);
	});

	test('/fresh @<agent> starts over; a bare name shows the usage', async () => {
		const { type, lines } = await shell();
		await type('/fresh @helper');
		assert.match(lines.at(-1)!, /^helper starts fresh/);
		await type('/fresh helper');
		assert.equal(lines.at(-1), 'Usage: /fresh @<agent>');
	});
});

describe('rules', () => {
	test('the verb is the rule, for the agent\'s reads, sensitive reads, changes and sending', async () => {
		const { type, helper, lines } = await shell();
		await type('/deny @helper read');
		await type('/allow @helper read sensitive');
		await type('/allow @helper change');
		await type('/deny @helper send');
		assert.deepEqual(helper.policy, { read: 'deny', readSensitive: 'allow', mutating: 'allow', send: 'deny' });
		assert.equal(lines.at(-1), '@helper: deny read, allow read sensitive, allow change, deny send');
	});

	test('what cannot be set is refused with what to do instead', async () => {
		const { type, helper, lines } = await shell();
		await type('/allow @helper send');
		assert.match(lines.at(-1)!, /asks at least/);
		await type('/deny @helper change');
		assert.match(lines.at(-1)!, /\/deny @helper change caps\/<group>\/<name>/);
		await type('/allow @helper change sensitive');
		assert.match(lines.at(-1)!, /^Usage: /);
		await type('/allow helper change');
		assert.match(lines.at(-1)!, /^Usage: /);
		assert.deepEqual(helper.policy, { read: 'allow', readSensitive: 'ask', mutating: 'ask', send: 'ask' });
	});

	test('a capability is named as a program imports it, and /reset removes its rules', async () => {
		const { type, helper, lines } = await shell();
		await type('/deny @helper read caps/secret/salary');
		await type('/deny @helper send caps/out/send');
		assert.equal(helper.ruleFor('secret/salary', 'read'), 'deny');
		assert.equal(helper.ruleFor('out/send', 'send'), 'deny');
		await type('/agents');
		assert.match(lines.at(-1)!, /deny send caps\/out\/send, deny read caps\/secret\/salary/);

		await type('/deny @helper read secret/salary');
		assert.match(lines.at(-1)!, /^No capability or projection "secret\/salary"/);

		await type('/reset @helper caps/secret/salary');
		assert.equal(helper.ruleFor('secret/salary', 'read'), 'ask');
		assert.equal(helper.ruleFor('out/send', 'send'), 'deny', 'the other capability keeps its rule');
	});

	test('a floored capability says it still asks', async () => {
		const { type, lines } = await shell();
		await type('/allow @helper change caps/act/unlock');
		assert.match(lines.at(-1)!, /It still asks/);
	});
});

describe('browsing and running', () => {
	test('/ls and /cat use the same names', async () => {
		const { type, lines } = await shell();
		await type('/ls');
		assert.equal(lines.at(-1), 'caps/\n@helper');
		await type('/ls caps');
		assert.match(lines.at(-1)!, /^caps\/act$/m);
		await type('/ls caps/act');
		assert.match(lines.at(-1)!, /^restart /m);
		await type('/ls @helper');
		assert.equal(lines.at(-1), '(no programs yet)');
		await type('/cat caps/act/restart');
		assert.match(lines.at(-1)!, /^Restart the box/);
		await type('/cat /caps/act/restart');
		assert.match(lines.at(-1)!, /not found/);
	});

	test('/run takes @<agent>/<program>', async () => {
		const { type, lines } = await shell();
		await type('/run @helper/missing');
		assert.match(lines.at(-1)!, /^\/run: There is no program "missing"/);
		await type('/run helper/missing');
		assert.match(lines.at(-1)!, /^Usage: \/run @<agent>\/<program>/);
	});

	test('/stop names a view from /views', async () => {
		const { type, lines } = await shell();
		await type('/views');
		assert.equal(lines.at(-1), 'Nothing is running.');
		await type('/stop v9');
		assert.match(lines.at(-1)!, /^\/stop: no view v9/);
	});
});

describe('an agent for a harness', () => {
	test('is made with "open", and the user is told what that changes and how to connect one', async () => {
		const { type, lines, agents } = await shell();
		await type('/new @outsider act,secret open');
		assert.deepEqual(agents.get('outsider')!.containment, { kind: 'open' });
		assert.match(lines.at(-1)!, /every change asks, whatever you allow/);
		assert.match(lines.at(-1)!, /Nothing here listens for a harness\./);
		await type('/new @other act closed');
		assert.equal(lines.at(-1), 'Usage: /new @<agent> <group,group> [open]');
		assert.equal(agents.has('other'), false);
	});

	test('is marked in /agents, with what it holds from the start', async () => {
		const { type, lines } = await shell();
		await type('/new @outsider act open');
		await type('/agents');
		assert.match(lines.at(-1)!, /@outsider\s+act\s+.*· open$/m);
		assert.doesNotMatch(lines.at(-1)!, /@helper.*open/);
		await type('/ask @outsider change');
		assert.match(lines.at(-1)!, /It holds what it read from its own harness: \/fresh @outsider forgets all but its harness\.$/);
	});

	test('is not sent messages from here, addressed or routed', async () => {
		const { type, lines, conversations } = await shell();
		await type('/new @outsider act open');
		await type('@outsider restart the box');
		assert.equal(lines.at(-1), 'outsider is driven by a harness of its own: talk to it there.');
		await conversations.idle();
	});

	test('/connect says how for an open agent, and why not for another', async () => {
		const { type, lines } = await shell();
		await type('/new @outsider act open');
		await type('/connect @outsider');
		assert.equal(lines.at(-1), 'Nothing here listens for a harness.');
		await type('/connect @helper');
		assert.match(lines.at(-1)!, /^helper is driven by the model here\./);
		await type('/connect');
		assert.equal(lines.at(-1), 'Usage: /connect @<agent>');
	});
});
