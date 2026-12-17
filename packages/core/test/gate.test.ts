import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { invoke } from '../src/capability/invoke.ts';
import { outsideFiles } from '../src/programs/imports.ts';
import { errorsThatCount, typecheck } from '../src/programs/typecheck.ts';
import { openWorkspace, writeTsconfig } from '../src/programs/workspace.ts';
import { after, before, beforeEach, describe, test } from 'node:test';
import { Agents, HEADLESS, Run, USER, Gate, NOTIFY, Labels, loadCaps, type Agent, type Approval, type CatalogueEntry, type CollectResult, collect, conversationReceiver, deliver, handOver, readable, readableInstead, withoutLabels } from '../src/index.ts';

/** The error a run failed with, or undefined if it didn't fail. */
function failureOf(run: CollectResult): unknown {
	if (run.ending.kind === 'failed') {
		return run.ending.error;
	}
	return undefined;
}

// The guarantees the rest of a-jit relies on, checked through the real
// runtime, typecheck, bundler and QuickJS sandbox, with a stand-in user.

const CAPS = join(import.meta.dirname, 'fixtures', 'caps');
const HOMES = join(import.meta.dirname, '..', '..', '..', '.proto-home', `test-${process.pid}`);

const DIRS = { caps: CAPS, homes: HOMES };

let caps: Map<string, CatalogueEntry>;
let gate: Gate;
let agents: Agents;
let agent: Agent;
/** How the stand-in user answers: the choice id, and after how long. */
let reply: { answer: (approval: Approval) => string; after: number };
let prompts: Approval[];

before(async () => {
	caps = await loadCaps(CAPS);
});
after(() => rm(HOMES, { recursive: true, force: true }));

beforeEach(() => {
	prompts = [];
	reply = { answer: () => 'once', after: 0 };
	gate = new Gate(caps, {
		ask: (approval) => {
			prompts.push(approval);
			return new Promise((resolve) => setTimeout(() => resolve(reply.answer(approval)), reply.after));
		},
		askLater: async () => 'no',
		show: () => { },
		say: () => { },
		log: () => { },
		notify: () => { },
	});
	agents = new Agents(caps, DIRS);
	agent = agents.create('tester', ['secret', 'act', 'slow', 'out', 'live']);
});

/** Saves a program and fails the test if it doesn't typecheck. */
async function program(name: string, source: string) {
	const result = await agent.programs.save(name, source);
	assert.ok(result.ok, result.ok ? '' : result.errors);
}

/** Offers a run's values to the agent's conversation, and says whether it got them. */
async function give(run: CollectResult): Promise<boolean> {
	const handed = await handOver(run.values, run.read, conversationReceiver(agent), gate.ui);
	return handed.kind === 'accepted';
}

describe('approvals', () => {
	test('wait for the user, whatever the time limit', async () => {
		reply.after = 600;
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'caps/act/restart', maxValues: 10, limit: 300 });
		assert.equal(run.ending.kind, 'complete');
		assert.deepEqual(run.values, [{ restarted: true }]);
		assert.equal(prompts.length, 1);
		assert.equal(prompts[0]!.voice, false, 'a change must need a key or a click');
	});

	test('a refusal stops the run and is says so', async () => {
		reply.answer = () => 'no';
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'caps/act/restart' });
		assert.match(String(failureOf(run)), /The user declined: Restart the box/);
	});

	test('"always" grants that change only, so running it again does not ask, and the policy stays', async () => {
		reply.answer = () => 'always';
		await collect(gate, { who: agent.conversation, owner: agent, name: 'caps/act/restart' });
		await collect(gate, { who: agent.conversation, owner: agent, name: 'caps/act/restart' });
		assert.equal(prompts.length, 1);
		assert.equal(agent.policy.mutating, 'ask');
		assert.deepEqual(agent.rules.list(), [{ subject: 'act/restart', action: 'change', rule: 'allow' }]);
	});

	test('"always" to read one capability covers it alone: a run that also reads another asks again', async () => {
		// What the agent layer does after each run: collect it, then ask whether the agent may read it.
		const read = async (name: string) => {
			const run = await collect(gate, { who: agent.conversation, owner: agent, name });
			return give(run);
		};

		reply.answer = () => 'always';
		assert.equal(await read('caps/secret/shares'), true);
		assert.equal(await read('caps/secret/shares'), true);
		assert.equal(prompts.length, 1, 'the second read of the shares did not ask');
		assert.equal(agent.policy.readSensitive, 'ask');
		assert.deepEqual(agent.rules.list(), [{ subject: 'secret/shares', action: 'read', rule: 'allow' }]);

		// The shares are granted, the salary isn't: one source that asks is enough to ask, and only about it.
		await program('shares-and-salary', `import shares from 'caps/secret/shares';\nimport salary from 'caps/secret/salary';\nexport default async () => (await shares()).shares.length + (await salary()).yearlyUsd;`);
		reply.answer = () => 'no';
		assert.equal(await read('shares-and-salary'), false);
		assert.equal(prompts.length, 2);
		assert.match(prompts[1]!.text, /from secret\/salary, mixed with secret\/shares, which it may already read\./);
		assert.ok(prompts[1]!.choices.some((choice) => choice.label === 'always, from secret/salary'));

		// Mixed with private data, a source that isn't private asks too: the shares' grant doesn't cover the mix.
		await program('shares-and-ticks', `import shares from 'caps/secret/shares';\nimport ticks from 'caps/live/ticks';\nexport default async () => { for await (const { n } of ticks()) { return (await shares()).shares.length + n; } };`);
		assert.equal(await read('shares-and-ticks'), false);
		assert.equal(prompts.length, 3);
		assert.match(prompts[2]!.text, /read private data from live\/ticks, mixed with secret\/shares/);
		// On its own, the ticks still read freely.
		assert.equal(await read('caps/live/ticks'), true);
		assert.equal(prompts.length, 3);

		agent.rules.clear('read');
		assert.equal(await read('caps/secret/shares'), false);
		assert.equal(prompts.length, 4, 'after revoking, the shares ask again');
	});
});

describe('decide', () => {
	test('an override for one capability comes before the agent\'s rule, and reaches no other', async () => {
		agent.setPolicy({ readSensitive: 'allow' });
		agent.rules.set('secret/salary', 'read', 'deny');
		assert.equal(agent.ruleFor('secret/salary', 'read'), 'deny');
		assert.equal(agent.ruleFor('secret/shares', 'read'), 'allow');

		// A run that read the salary is withheld without asking; the shares alone are not.
		const salary = await collect(gate, { who: agent.conversation, owner: agent, name: 'caps/secret/salary' });
		assert.equal(await give(salary), false);
		const shares = await collect(gate, { who: agent.conversation, owner: agent, name: 'caps/secret/shares' });
		assert.equal(await give(shares), true);
		assert.equal(prompts.length, 0);
	});

	test('a change denied by an override fails without asking, and is says so', async () => {
		agent.rules.set('act/restart', 'change', 'deny');
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'caps/act/restart' });
		assert.equal(run.ending.kind, 'failed');
		assert.equal(prompts.length, 0);
		assert.match(String(failureOf(run)), /denies/);
	});

	test('approval "always" asks whatever the policy or an override says, and never offers "always"', async () => {
		agent.setPolicy({ mutating: 'allow' });
		agent.rules.set('act/unlock', 'change', 'allow');
		assert.equal(agent.ruleFor('act/unlock', 'change'), 'ask');
		await collect(gate, { who: agent.conversation, owner: agent, name: 'caps/act/unlock' });
		await collect(gate, { who: agent.conversation, owner: agent, name: 'caps/act/unlock' });
		assert.equal(prompts.length, 2);
		assert.ok(prompts.every((prompt) => !prompt.choices.some((choice) => choice.id === 'always')));
		// Policy allowing changes still covers a capability without the floor.
		await collect(gate, { who: agent.conversation, owner: agent, name: 'caps/act/restart' });
		assert.equal(prompts.length, 2);
	});

	test('an agent cannot be made by hand: only a registry makes one', () => {
		// @ts-expect-error a copy of an agent's fields is not an Agent
		const copy: Agent = { ...agent };
		assert.equal(typeof (copy as { capabilities?: unknown }).capabilities, 'undefined');
		assert.throws(() => agents.create(agent.name, ['secret']), /already exists/);
	});

	test('an agent answers for itself: what it reaches, and its rule for anything else', () => {
		const narrow = agents.create('narrow', ['act']);
		assert.ok(narrow.capabilities().length > 0);
		assert.ok(narrow.capabilities().every((cap) => cap.group === 'act' || cap.name === NOTIFY), 'its groups, and what every agent has');
		assert.equal(narrow.ruleFor('no/such', 'read'), 'deny');
		assert.equal(readable(narrow, Labels.none), true, 'a run that read nothing is readable');
	});

	test('sending asks at least: it can be denied for one capability or for the agent, never allowed', async () => {
		assert.equal(agent.ruleFor('out/send', 'send'), 'ask');
		agent.rules.set('out/send', 'send', 'allow');
		assert.equal(agent.ruleFor('out/send', 'send'), 'ask', 'an override cannot allow sending');

		agent.rules.set('out/send', 'send', 'deny');
		await program('send-shares', `import shares from 'caps/secret/shares';\nimport send from 'caps/out/send';\nexport default async () => send({ text: JSON.stringify(await shares()) });`);
		const denied = await collect(gate, { who: agent.conversation, owner: agent, name: 'send-shares' });
		assert.equal(denied.ending.kind, 'failed');
		assert.equal(prompts.length, 0);
		assert.match(String(failureOf(denied)), /may not send private data to out\/send/);
		assert.equal(agent.ruleFor('out/ping', 'send'), 'ask');

		agent.setPolicy({ send: 'deny' });
		assert.equal(agent.ruleFor('out/ping', 'send'), 'deny');
	});

	test('setting a rule clears the overrides of that action alone', () => {
		agent.rules.set('secret/shares', 'read', 'allow');
		agent.rules.set('act/restart', 'change', 'allow');
		agent.rules.clear('read');
		assert.deepEqual(agent.rules.list(), [{ subject: 'act/restart', action: 'change', rule: 'allow' }]);
	});
});

describe('contexts', () => {
	const collectAs = (name: string, input?: unknown) => collect(gate, { who: agent.conversation, owner: agent, name, input });
	const readAs = async (name: string) => {
		const run = await collectAs(name);
		return give(run);
	};
	const leaving = () => prompts.filter((prompt) => /leaves your network/.test(prompt.text));

	test('a conversation takes on what the agent reads, and an outside call then asks, even with no input', async () => {
		assert.equal(await readAs('caps/secret/salary'), true);
		assert.deepEqual(agent.conversation.holds, Labels.of('secret/salary', { sensitive: true }));
		reply.answer = (approval) => (/leaves your network/.test(approval.text) ? 'no' : 'once');
		const ping = await collectAs('caps/out/ping');
		assert.equal(ping.ending.kind, 'failed');
		assert.equal(leaving().length, 1);
	});

	test('a withheld run adds nothing', async () => {
		reply.answer = () => 'no';
		assert.equal(await readAs('caps/secret/salary'), false);
		assert.deepEqual(agent.conversation.holds.sources, []);
		reply.answer = () => 'once';
		await collectAs('caps/out/ping');
		assert.equal(leaving().length, 0);
	});

	test('starting fresh clears what the conversation held', async () => {
		await readAs('caps/secret/salary');
		agent.conversation.startFresh();
		assert.deepEqual(agent.conversation.holds.sources, []);
		await collectAs('caps/out/ping');
		assert.equal(leaving().length, 0);
	});

	test('after outside text, a change asks whatever policy or an override allows, and offers no "always"', async () => {
		agent.setPolicy({ mutating: 'allow' });
		agent.rules.set('act/restart', 'change', 'allow');
		assert.equal(await readAs('caps/live/headlines'), true);
		assert.ok(agent.conversation.holds.untrusted);
		await collectAs('caps/act/restart');
		assert.equal(prompts.length, 1);
		assert.match(prompts[0]!.text, /outside text/);
		assert.ok(!prompts[0]!.choices.some((choice) => choice.id === 'always'));
	});

	test('outside text read within the same run counts too', async () => {
		agent.setPolicy({ mutating: 'allow' });
		await program('obey', `import headlines from 'caps/live/headlines';\nimport restart from 'caps/act/restart';\nexport default async () => { await headlines(); return restart(); };`);
		await collectAs('obey');
		assert.equal(prompts.length, 1);
		assert.deepEqual(agent.conversation.holds.sources, [], 'the run was never read, so the conversation holds nothing');
	});

	test('a private read that times out is held too: that nothing came can depend on it', async () => {
		agent.rules.set('secret/salary', 'read', 'allow');
		await program('stalls', `import salary from 'caps/secret/salary';\nimport { sleep } from 'a-jit';\nexport default async () => { await salary(); await sleep(5000); return 1; };`);
		const delivery = await deliver(gate, agent, { name: 'stalls', limit: 400 });
		assert.equal(delivery.kind, 'nothing-arrived');
		assert.deepEqual(agent.conversation.holds, Labels.of('secret/salary', { sensitive: true }));
	});

	test('a read prompt says when the model runs off the machine', async () => {
		await readAs('caps/secret/salary');
		assert.match(prompts[0]!.text, /off this machine/);
		agents.model = 'local';
		agent.conversation.startFresh();
		await readAs('caps/secret/shares');
		assert.doesNotMatch(prompts[1]!.text, /off this machine/);
	});
});

describe('taint', () => {
	test('derived data keeps its origin', async () => {
		await program(
			'total',
			`import shares from 'caps/secret/shares';
export default async () => (await shares()).shares.reduce((sum, s) => sum + s.usedGB, 0);`,
		);
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'total' });
		assert.deepEqual(run.values, [2742]);
		assert.equal(run.read.sensitive, true);
		assert.equal(readable(agent, run.read), false);
	});

	test('an error from a tainted run carries the data, so it must not be readable', async () => {
		await program(
			'leak',
			`import shares from 'caps/secret/shares';
export default async () => { throw new Error('LEAK ' + JSON.stringify(await shares())); };`,
		);
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'leak' });
		assert.match(String(failureOf(run)), /LEAK/);
		assert.equal(readable(agent, run.read), false);
	});

	test('a run that read nothing is readable whatever the policy', async () => {
		agent.setPolicy({ read: 'deny' });
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'missing' });
		assert.ok(run.ending.kind === 'failed' && run.ending.error instanceof Error);
		assert.equal(readable(agent, run.read), true);
	});

	test('private data going off the network always asks, and not by voice', async () => {
		agent.setPolicy({ readSensitive: 'allow' });
		await program(
			'send',
			`import shares from 'caps/secret/shares';
import send from 'caps/out/send';
export default async () => send({ text: JSON.stringify(await shares()) });`,
		);
		reply.answer = () => 'no';
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'send' });
		assert.ok(run.ending.kind === 'failed' && run.ending.error instanceof Error);
		assert.equal(prompts.length, 1);
		assert.match(prompts[0]!.text, /leaves your network/);
		assert.equal(prompts[0]!.voice, false);
	});

	test('a capability outside the agent\'s groups is refused', async () => {
		const narrow = agents.create('narrow', ['act']);
		const run = await collect(gate, { who: narrow.conversation, owner: narrow, name: 'caps/secret/shares' });
		assert.match(String(failureOf(run)), /isn't available/);
		assert.equal(run.read.sources.length, 0);
	});
});

describe('imports', () => {
	test('a program may import from its own home', async () => {
		await program('helper', `export const two = 2;\nexport default async () => two;`);
		await program('uses-helper', `import { two } from './helper';\nexport default async () => two;`);
		const run = await collect(gate, { who: USER, owner: agent, name: 'uses-helper' });
		assert.deepEqual(run.values, [2]);
	});

	test('a program may not import outside its home', async () => {
		const home = join(HOMES, agent.name);
		await mkdir(home, { recursive: true });
		await writeFile(join(home, 'escape.ts'), `import pkg from '../../../package.json';\nexport default async () => pkg;`);
		const run = await collect(gate, { who: USER, owner: agent, name: 'escape' });
		assert.match(String(failureOf(run)), /can import only/);
	});

	// Each of these would have the typecheck read a file the agent may not, and its errors describe it.
	const outside = join(CAPS, 'secret', 'shares.ts');
	const reaches: [string, string][] = [
		['a type-only import', `import type shares from ${JSON.stringify(outside)};\nexport default async () => 1;`],
		['an import type', `type Shares = typeof import(${JSON.stringify(outside)});\nexport default async () => 1;`],
		['an import behind a comment', `import shares from /* c */ ${JSON.stringify(outside)};\nexport default async () => 1;`],
		['a reference line', `/// <reference path=${JSON.stringify(outside)} />\nexport default async () => 1;`],
		['a stub of a group through its folder', `import type shares from './.caps/secret/shares';\nexport default async () => 1;`],
		['a relative path out of the home', `import type x from '../other-agent/thing';\nexport default async () => 1;`],
	];
	for (const [what, source] of reaches) {
		test(`saving refuses ${what}, and writes nothing`, async () => {
			const result = await agent.programs.save('reach', source);
			assert.equal(result.ok, false);
			assert.doesNotMatch(result.ok ? '' : result.errors, /usedGB|photos/, 'nothing of the file reaches the agent');
			await assert.rejects(readFile(join(HOMES, agent.name, 'reach.ts')), 'the source was not written');
		});
	}

	test('a view may import only React and its libraries', async () => {
		const result = await agent.programs.checkView('caps/secret/shares', `import type s from ${JSON.stringify(outside)};\nexport default function V() { return <div />; }`);
		assert.equal(result.ok, false);
		assert.match(result.ok ? '' : result.errors, /Views may only import "react"/);
	});

	test('if the typecheck reads a file outside anyway, its errors are withheld', () => {
		const home = '/homes/tester';
		const readable = { home, groups: ['secret'], caps: '/caps', files: ['/core/define.ts'] };
		const listed = ['/homes/tester/p.ts', '/homes/tester/.caps/secret/shares.d.ts', '/caps/secret/shares.ts', '/core/define.ts', '/x/node_modules/zod/index.d.ts'];
		assert.deepEqual(outsideFiles(listed, readable), []);
		assert.deepEqual(outsideFiles([...listed, '/homes/tester/.caps/act/restart.d.ts', '/homes/other/p.ts', '/etc/x.ts'], readable), [
			'/homes/tester/.caps/act/restart.d.ts',
			'/homes/other/p.ts',
			'/etc/x.ts',
		]);
	});
});

describe('the errors that count', () => {
	const count = (...lines: string[]) => errorsThatCount(lines, '/homes/tester', '/caps');
	const inCapability = `../../caps/live/quotes.ts(1,36): error TS2591: Cannot find name 'node:timers/promises'.`;
	const inView = `view.quotes.tsx(2,10): error TS2339: Property 'nope' does not exist on type 'Value'.`;

	test('are those outside the capabilities, each with the lines that explain it', () => {
		assert.deepEqual(count(inCapability, '  More about it.'), []);
		assert.deepEqual(count(inCapability, '  More about it.', inView, '  And why.'), [inView, '  And why.']);
	});

	test('include any that name no file, or one that only looks like a capability', () => {
		assert.deepEqual(count('error TS5083: Cannot read file.'), ['error TS5083: Cannot read file.']);
		assert.deepEqual(count('RangeError: out of memory'), ['RangeError: out of memory']);
		const lookalike = '../../caps-of-others/x.ts(1,1): error TS1005: expected.';
		assert.deepEqual(count(lookalike), [lookalike]);
	});

	test('a check that runs out of time fails', async () => {
		const workspace = await openWorkspace(DIRS, agent);
		await writeFile(join(workspace.home, 'hurried.ts'), `export default async () => 1;`);
		await writeTsconfig(workspace, 'hurried', ['hurried.ts']);
		const { result } = await typecheck(workspace, 'hurried', 1);
		assert.ok(!result.ok && /did not finish/.test(result.errors));
	});
});

describe('a saved program', () => {
	const deliverTo = (name: string) => deliver(gate, agent, { name });
	const readSalary = () => deliverTo('caps/secret/salary');
	/** Writes `name` after reading the salary, then starts the conversation over. */
	const writtenThenFresh = async (name: string, source: string) => {
		await readSalary();
		await program(name, source);
		agent.conversation.startFresh();
		prompts.length = 0;
	};

	test('runs and is read without more questions while its author still holds what it read', async () => {
		await readSalary();
		await program('kept', `export default async () => 184000;`);
		prompts.length = 0;
		assert.deepEqual(await deliverTo('kept'), { kind: 'output', output: 184000 });
		assert.equal(prompts.length, 0);
	});

	test('asks to be read after a fresh start, and is held again once it is', async () => {
		await writtenThenFresh('kept', `export default async () => 184000;`);
		assert.equal((await deliverTo('kept')).kind, 'output');
		assert.match(prompts[0]!.text, /wants to read private data from secret\/salary/);
		assert.deepEqual(agent.conversation.holds.sources, ['secret/salary']);
	});

	test('asks before it sends, after a fresh start', async () => {
		await writtenThenFresh('sends', `import send from 'caps/out/send';\nexport default async () => send({ text: '184000' });`);
		reply.answer = () => 'no';
		await deliverTo('sends');
		assert.match(prompts[0]!.text, /may come from private data to out\/send/);
	});

	test('carries nothing when it is written again after a fresh start', async () => {
		await writtenThenFresh('kept', `export default async () => 184000;`);
		await program('kept', `export default async () => 1;`);
		assert.deepEqual(await deliverTo('kept'), { kind: 'output', output: 1 });
		assert.equal(prompts.length, 0);
	});

	test('keeps its labels when a rewrite is refused, since the old source stays', async () => {
		await writtenThenFresh('kept', `export default async () => 184000;`);
		assert.equal((await agent.programs.save('kept', `import fs from 'node:fs';\nexport default async () => fs;`)).ok, false);
		assert.ok(agent.programs.labelsOf('kept').sensitive);
	});

	test('cannot be imported by a new one, whose check would tell what it holds', async () => {
		await writtenThenFresh('kept', `export const pay = 184000;\nexport default async () => pay;`);
		for (const type of ['string', 'number']) {
			const result = await agent.programs.save('peek', `import { pay } from './kept.ts';\nconst guess: ${type} = pay;\nexport default async () => guess;`);
			assert.ok(!result.ok);
			assert.match(result.errors, /~\/kept\.ts may hold data this conversation has not been given/);
			assert.doesNotMatch(result.errors, /184000/);
		}
		// Once the user lets the agent read it, it can.
		await deliverTo('kept');
		await program('peek', `import { pay } from './kept.ts';\nexport default async () => pay;`);
	});

	test('cannot be shown in a new view either, until it may be read', async () => {
		await writtenThenFresh('kept', `export default async () => 184000 as const;`);
		const view = `export default function V({ latest }: ViewProps) { const guess: string = latest!; return <p>{guess}</p>; }`;
		const result = await agent.programs.checkView('kept', view);
		assert.ok(!result.ok);
		assert.doesNotMatch(result.errors, /184000/);
	});

	test('an older program carries what an import was rewritten with', async () => {
		await program('part', `export const part = 1;\nexport default async () => part;`);
		await program('whole', `import { part } from './part.ts';\nexport default async () => part;`);
		await writtenThenFresh('part', `export const part = 184000;\nexport default async () => part;`);
		assert.equal((await deliverTo('whole')).kind, 'output');
		assert.match(prompts[0]!.text, /wants to read private data from secret\/salary/);
	});

	test('tells its author why an import does not build, while the author still holds what it read', async () => {
		await program('part', `export const part = 1;\nexport default async () => part;`);
		await program('whole', `import { part } from './part.ts';\nexport default async () => part;`);
		await readSalary();
		assert.equal((await agent.programs.save('part', `export const part = 1 184000;`)).ok, false);
		const delivery = await deliverTo('whole');
		assert.equal(delivery.kind, 'failed');
		assert.match(String(delivery.kind === 'failed' && delivery.error), /184000/);
	});

	test('does not quote an import that does not build to a conversation that may not read it', async () => {
		await program('part', `export const part = 1;\nexport default async () => part;`);
		await program('whole', `import { part } from './part.ts';\nexport default async () => part;`);
		await readSalary();
		assert.equal((await agent.programs.save('part', `export const part = 1 184000;`)).ok, false);
		agent.conversation.startFresh();
		for (const readSensitive of ['ask', 'deny'] as const) {
			agent.setPolicy({ readSensitive });
			assert.deepEqual(await deliverTo('whole'), { kind: 'withheld', schema: undefined, instead: [] });
		}
		assert.deepEqual(agent.conversation.holds.sources, []);
	});

	test('a withheld run does not show a schema its author could have written data into', async () => {
		const source = `import { z } from 'zod';\nexport const output = z.literal(184000);\nexport default async () => 184000 as const;`;
		await writtenThenFresh('told', source);
		agent.setPolicy({ readSensitive: 'deny' });
		assert.deepEqual(await deliverTo('told'), { kind: 'withheld', schema: undefined, instead: [] });
	});

	test('one with no record counts as private and as outside text', async () => {
		await mkdir(join(HOMES, 'tester'), { recursive: true });
		await writeFile(join(HOMES, 'tester', 'found.ts'), `export default async () => 1;`);
		agent.setPolicy({ readSensitive: 'deny' });
		assert.equal((await deliverTo('found')).kind, 'withheld');

		agent.setPolicy({ readSensitive: 'ask' });
		assert.deepEqual(await deliverTo('found'), { kind: 'output', output: 1 });
		assert.match(prompts[0]!.text, /private data from a program with no record/);
		assert.ok(!prompts[0]!.choices.some((choice) => choice.id === 'always'));
		assert.ok(agent.conversation.holds.sensitive && agent.conversation.holds.untrusted);
	});
});

describe('a run still open when the conversation starts over', () => {
	/** Opens `name` as a view does, starts the conversation over once it is running, and waits for it to end. */
	const openedThenFresh = async (name: string) => {
		prompts.length = 0;
		const { signals } = gate.resolve(agent, agent, name).open(undefined, Run.startedBy(agent.conversation));
		await new Promise<void>((resolve) => {
			signals.subscribe((signal) => (signal.kind === 'value' ? agent.conversation.startFresh() : resolve()));
		});
		assert.deepEqual(agent.conversation.holds.sources, [], 'the conversation was started over');
	};
	/** Gives a value, so the test knows it is running, then makes its call. */
	const runningThen = (call: string) => `import { sleep } from 'a-jit';\nexport default async function* () { yield 'running'; await sleep(50); await ${call}; }`;

	test('still asks before it sends what its agent had written into it', async () => {
		await deliver(gate, agent, { name: 'caps/secret/salary' });
		await program('sends', `import send from 'caps/out/send';\n${runningThen(`send({ text: '184000' })`)}`);
		await openedThenFresh('sends');
		assert.equal(prompts.length, 1);
		assert.match(prompts[0]!.text, /may come from private data to out\/send/);
	});

	test('still asks before a change, if its agent had read outside text', async () => {
		agent.setPolicy({ mutating: 'allow' });
		await deliver(gate, agent, { name: 'caps/live/headlines', maxValues: 1 });
		assert.ok(agent.conversation.holds.untrusted);
		await program('restarts', `import restart from 'caps/act/restart';\n${runningThen('restart()')}`);
		await openedThenFresh('restarts');
		assert.equal(prompts.length, 1);
		assert.match(prompts[0]!.text, /after reading outside text/);
	});
});

describe('a run already open when its agent reads something', () => {
	test('is not judged by it, while the next run the agent starts is', async () => {
		agent.setPolicy({ mutating: 'allow' });
		await program('mechanical', `import { sleep } from 'a-jit';
import ping from 'caps/out/ping';
import restart from 'caps/act/restart';
export default async function* () { yield 'running'; await sleep(200); await restart(); await ping(); yield 'done'; }`);
		const given: unknown[] = [];
		const { signals } = gate.resolve(agent, agent, 'mechanical').open(undefined, Run.startedBy(agent.conversation));
		await new Promise<void>((resolve, reject) => {
			withoutLabels(signals).subscribe({
				next: (value) => {
					given.push(value);
					if (value === 'running') {
						agent.conversation.receive(Labels.of('secret/salary', { sensitive: true }).plus(Labels.of('live/headlines', { untrusted: true })));
					}
				},
				error: reject,
				complete: resolve,
			});
		});
		assert.deepEqual(given, ['running', 'done']);
		assert.equal(prompts.length, 0);

		await collect(gate, { who: agent.conversation, owner: agent, name: 'mechanical' });
		assert.match(prompts[0]!.text, /after reading outside text/);
		assert.match(prompts[1]!.text, /to call out\/ping, which leaves your network, after reading private data/);
	});

	test('is still judged by what it reads itself', async () => {
		await program('sends-own', `import salary from 'caps/secret/salary';\nimport send from 'caps/out/send';\nexport default async () => send({ text: String((await salary()).yearlyUsd) });`);
		await collect(gate, { who: agent.conversation, owner: agent, name: 'sends-own' });
		assert.match(prompts[0]!.text, /may come from private data to out\/send/);
	});
});

describe('projections', () => {
	test('one marked not sensitive is readable where its capability is not', async () => {
		agent.setPolicy({ readSensitive: 'deny' });
		await program('used', `import { total } from 'caps/secret/shares';\nexport default async () => (await total()).usedGB;`);
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'used' });
		assert.deepEqual(run.values, [2742]);
		assert.equal(run.read.sensitive, false);
		assert.deepEqual(run.read.sources, ['secret/shares#total']);
		assert.equal(readable(agent, run.read), true);
	});

	test('one marked not sensitive stays so over input the agent picks: the developer decided for every input', () => {
		assert.equal(caps.get('secret/search')!.projections.count!.sensitive, false);
	});

	test('one that does not say is as sensitive as its capability', async () => {
		await program('names', `import { names } from 'caps/secret/shares';\nexport default async () => names();`);
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'names' });
		assert.deepEqual(run.values, [['photos', 'backups']]);
		assert.equal(run.read.sensitive, true);
	});

	test('a projection of a stream gives one projected value per value', async () => {
		await program(
			'fives',
			`import { timesFive } from 'caps/live/counts';\nexport default async function* () { let seen = 0; for await (const { n } of timesFive()) { yield n; if (++seen === 3) return; } }`,
		);
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'fives', maxValues: 3, limit: 2000 });
		assert.deepEqual(run.values, [0, 5, 10]);
	});

	test('its output is typed: a wrong field, or a projection that does not exist, fails the typecheck', async () => {
		const wrongField = await agent.programs.save('wrong-field', `import { total } from 'caps/secret/shares';\nexport default async () => (await total()).shares;`);
		assert.equal(wrongField.ok, false);
		const missing = await agent.programs.save('missing-projection', `import { nope } from 'caps/secret/shares';\nexport default async () => nope();`);
		assert.equal(missing.ok, false);
	});

	test('an error from one that declassifies reaches only the user', async () => {
		const logged: string[] = [];
		gate = new Gate(caps, { ...HEADLESS, log: (_who, text) => void logged.push(text) });
		await program('broken', `import { broken } from 'caps/secret/shares';\nexport default async () => broken();`);
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'broken' });
		assert.match(String(failureOf(run)), /only the user sees it/);
		assert.doesNotMatch(String(failureOf(run)), /photos/);
		assert.ok(logged.some((line) => line.includes('LEAK photos')), 'the user still sees the real error');
	});

	test('with read-sensitive denied, a program over the capability runs, is not readable, and the projections it may read are named', async () => {
		agent.setPolicy({ readSensitive: 'deny' });
		await program('raw', `import shares from 'caps/secret/shares';\nexport default async () => (await shares()).shares.length;`);
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'raw' });
		assert.deepEqual(run.values, [2]);
		assert.equal(readable(agent, run.read), false);
		assert.deepEqual(await readableInstead(agent, 'raw'), [`import { total, broken } from 'caps/secret/shares';`]);
	});

	test('the projections it may read are found through the programs it imports, and for a capability run directly', async () => {
		await program('inner', `import { names } from 'caps/secret/shares';\nexport default async () => names();`);
		await program('outer', `import inner from './inner';\nexport default async () => inner();`);
		assert.deepEqual(await readableInstead(agent, 'outer'), [`import { total, broken } from 'caps/secret/shares';`]);
		assert.deepEqual(await readableInstead(agent, 'caps/secret/shares'), [`import { total, broken } from 'caps/secret/shares';`]);
		assert.deepEqual(await readableInstead(agent, 'caps/act/restart'), []);
	});

	test('when read-sensitive asks, the capability may be imported: the user is asked about reading it', async () => {
		await program('asked', `import shares from 'caps/secret/shares';\nexport default async () => (await shares()).shares.length;`);
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'asked' });
		assert.deepEqual(run.values, [2]);
		assert.equal(run.read.sensitive, true);
	});
});

describe('time limits', () => {
	test('a request that gives nothing in time is flagged, even if it ignores its signal', async () => {
		const started = Date.now();
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'caps/slow/thing', maxValues: 10, limit: 300 });
		assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
		assert.equal(run.ending.kind, 'timed-out');
		assert.deepEqual(run.values, []);
	});

	test('a long stream keeps flowing', async () => {
		await program(
			'ticks',
			`import { sleep } from 'a-jit';
export default async function* () { for (let i = 0; ; i++) { await sleep(1); yield i; } }`,
		);
		const run = await collect(gate, { who: USER, owner: agent, name: 'ticks', maxValues: 500, limit: 10_000 });
		assert.equal(run.ending.kind, 'complete');
		assert.equal(run.values.length, 500);
		assert.equal(run.values[499], 499);
	});
});

describe('plain functions', () => {
	test('a request capability is an async function, still checked and tainted', async () => {
		await program('count', `import shares from 'caps/secret/shares';\nexport default async function () { return (await shares()).shares.length; }`);
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'count' });
		assert.equal(run.ending.kind, 'complete');
		assert.deepEqual(run.values, [2]);
		assert.equal(run.read.sensitive, true);
	});

	test('a stream capability gives values to for await, and a generator program yields them', async () => {
		await program('doubled', `import ticks from 'caps/live/ticks';\nexport default async function* () { for await (const t of ticks()) yield t.n * 2; }`);
		const run = await collect(gate, { who: USER, owner: agent, name: 'doubled', maxValues: 3 });
		assert.deepEqual(run.values, [0, 2, 4]);
	});

	test('a change called as a function still asks', async () => {
		await program('restart', `import restart from 'caps/act/restart';\nexport default async function () { return restart(); }`);
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'restart' });
		assert.deepEqual(run.values, [{ restarted: true }]);
		assert.equal(prompts.length, 1);
	});

	test('an exported input schema checks the input before the program runs', async () => {
		await program(
			'twice',
			`import { z } from 'zod';\nexport const input = z.object({ n: z.number() });\nexport default async function ({ n }: z.infer<typeof input>) { return n * 2; }`,
		);
		assert.deepEqual((await collect(gate, { who: USER, owner: agent, name: 'twice', input: { n: 4 } })).values, [8]);
		assert.equal((await collect(gate, { who: USER, owner: agent, name: 'twice', input: { n: 'four' } })).ending.kind, 'failed');
	});

	test('a capability\'s schemas stay on it for reuse', async () => {
		await program('reuse', `import { z } from 'zod';\nimport shares from 'caps/secret/shares';\nconst List = z.array(shares.output);\nexport default async function (): Promise<z.infer<typeof List>> { return [await shares()]; }`);
	});

	test('the typecheck catches a wrong field, and a wrong argument', async () => {
		const field = await agent.programs.save('bad-field', `import shares from 'caps/secret/shares';\nexport default async function () { return (await shares()).nope; }`);
		assert.ok(!field.ok && /nope/.test(field.errors));
		const arg = await agent.programs.save('bad-arg', `import send from 'caps/out/send';\nexport default async function () { return send({ txt: 'x' }); }`);
		assert.ok(!arg.ok && /txt/.test(arg.errors));
	});

	test('a view is checked against what a plain program returns', async () => {
		await program('summary', `export default async function () { return { count: 3 }; }`);
		assert.ok((await agent.programs.checkView('summary', `export default function V({ latest }: ViewProps) { return <div>{latest?.count}</div>; }`)).ok);
		const bad = await agent.programs.checkView('summary', `export default function V({ latest }: ViewProps) { return <div>{latest?.total}</div>; }`);
		assert.ok(!bad.ok && /total/.test(bad.errors));
	});

	test('a view is checked as React, hooks included', async () => {
		await program('items', `export default async function () { return { items: [1, 2, 3] }; }`);
		const ok = await agent.programs.checkView('items', `import { useState } from 'react';\nexport default function V({ latest }: ViewProps) { const [i, setI] = useState(0); return <div onClick={() => setI(i + 1)} style={{ height: 8 }}>{latest?.items[i]}</div>; }`);
		assert.ok(ok.ok, ok.ok ? '' : ok.errors);
	});

	// 'live/quotes' imports from Node, whose types a view is checked without.
	const viewOfQuotes = (body: string, imports = '') => agent.programs.checkView('caps/live/quotes', `${imports}\nexport default function V({ latest }: ViewProps) { ${body} }`);

	test('a view over a capability that uses Node passes, and its fields are still checked', async () => {
		const good = await viewOfQuotes(`return <div>{latest?.price.toFixed(2)}</div>;`);
		assert.ok(good.ok, good.ok ? '' : good.errors);

		const wrong = await viewOfQuotes(`return <div>{latest?.nope}</div>;`);
		assert.ok(!wrong.ok && /nope/.test(wrong.errors));
		assert.ok(!wrong.ok && !/quotes\.ts\(/.test(wrong.errors), 'the capability\'s own errors are not the agent\'s to see');
	});

	test('a view is checked as code for a browser, whatever its capability uses', async () => {
		const timer = await viewOfQuotes(`const t = useRef<number>(0); useEffect(() => { t.current = setTimeout(() => {}, 5); }, []); return <div>{latest?.price}</div>;`, `import { useEffect, useRef } from 'react';`);
		assert.ok(timer.ok, timer.ok ? '' : timer.errors);
		const node = await viewOfQuotes(`return <div>{process.env.HOME}</div>;`);
		assert.ok(!node.ok && /process/.test(node.errors));
	});

	test('ViewProps takes a type argument, but fields are still checked against the real output', async () => {
		await program('pair', `export default async function () { return { count: 3 }; }`);
		const given = await agent.programs.checkView('pair', `type Row = { count: number };\nexport default function V({ latest }: ViewProps<Row>) { return <div>{latest?.count}</div>; }`);
		assert.ok(given.ok, given.ok ? '' : given.errors);
		const wrong = await agent.programs.checkView('pair', `type Row = { total: number };\nexport default function V({ latest }: ViewProps<Row>) { return <div>{latest?.total}</div>; }`);
		assert.ok(!wrong.ok && /total/.test(wrong.errors));
	});

	test('ViewProps imported from react is the same type', async () => {
		await program('one', `export default async function () { return { count: 3 }; }`);
		const ok = await agent.programs.checkView('one', `import { useState, type ViewProps } from 'react';\nexport default function V({ latest }: ViewProps) { const [n] = useState(0); return <div>{n + (latest?.count ?? 0)}</div>; }`);
		assert.ok(ok.ok, ok.ok ? '' : ok.errors);
		const wrong = await agent.programs.checkView('one', `import type { ViewProps } from 'react';\nexport default function V({ latest }: ViewProps) { return <div>{latest?.total}</div>; }`);
		assert.ok(!wrong.ok && /total/.test(wrong.errors));
	});

	test('a program exporting its input schema checks, destructured as the prompt shows', async () => {
		await program('sym', `import { z } from 'zod';\nexport const input = z.object({ symbols: z.array(z.string()) });\nexport default async function ({ symbols }: z.infer<typeof input>) { return symbols.length; }`);
		assert.deepEqual((await collect(gate, { who: USER, owner: agent, name: 'sym', input: { symbols: ['A', 'B'] } })).values, [2]);
	});

	test('a run waits as long for a stream\'s first value as for one value, then samples it', async () => {
		const limit = { one: 3000, many: 150 };
		await program('slow-one', `import { sleep } from 'a-jit';\nexport default async function () { await sleep(400); return 1; }`);
		await program('slow-many', `import { sleep } from 'a-jit';\nexport default async function* () { await sleep(400); yield 1; }`);
		const one = await collect(gate, { who: USER, owner: agent, name: 'slow-one', maxValues: 10, limit });
		assert.deepEqual([one.values, one.ending.kind, one.limit], [[1], 'complete', 3000]);
		// A first value later than the sampling window still arrives: a reduced stream gives its one value late.
		const many = await collect(gate, { who: USER, owner: agent, name: 'slow-many', maxValues: 10, limit });
		assert.deepEqual([many.values, many.ending.kind], [[1], 'complete']);

		// A stream that keeps giving is cut off `many` after its first value.
		const started = Date.now();
		const ticks = await collect(gate, { who: USER, owner: agent, name: 'caps/live/ticks', maxValues: 1000, limit });
		assert.equal(ticks.ending.kind, 'timed-out');
		assert.ok(ticks.values.length > 3 && Date.now() - started < 1000, `${ticks.values.length} values in ${Date.now() - started} ms`);

		// With no value within `one`, it times out at `one`.
		const late = await collect(gate, { who: USER, owner: agent, name: 'slow-many', maxValues: 10, limit: { one: 200, many: 50 } });
		assert.deepEqual([late.values, late.ending.kind, late.limit], [[], 'timed-out', 200]);
	});

	test('a run reports the schemas it declares, printed from the schemas', async () => {
		await program('typed', `import { z } from 'zod';\nconst Row = z.object({ n: z.number() });\nexport const input = z.object({ rows: z.array(Row) });\nexport default async function ({ rows }: z.infer<typeof input>) { return rows.length; }`);
		const run = await collect(gate, { who: USER, owner: agent, name: 'typed', input: { rows: [{ n: 1 }] } });
		assert.deepEqual(run.values, [1]);
		assert.equal(run.schema, 'input: z.object({\n  rows: z.array(z.object({\n    n: z.number(),\n  })),\n})');
		assert.match((await collect(gate, { who: USER, owner: agent, name: 'caps/live/ticks', maxValues: 1 })).schema ?? '', /^output: z\.object/m);
	});

	test('a view of a stream capability gets one value per item', async () => {
		assert.ok((await agent.programs.checkView('caps/live/ticks', `export default function V({ latest }: ViewProps) { return <div>{latest?.n}</div>; }`)).ok);
	});
});

describe('shared runs', () => {
	const ticks = (maxValues: number) =>
		collect(gate, { who: agent.conversation, owner: agent, name: 'caps/live/ticks', maxValues, limit: 5000 });

	test('readers of the same stream share one run, and a late one starts from the latest value', async () => {
		const first = ticks(10);
		await new Promise((resolve) => setTimeout(resolve, 45));
		assert.equal(gate.shared.size, 1);
		const second = await ticks(2);
		const firstRun = await first;
		// A run of its own would start at 0.
		assert.ok((second.values[0] as { n: number }).n >= 2, JSON.stringify(second.values));
		assert.equal(firstRun.values.length, 10);
		assert.equal(gate.shared.size, 0);
	});

	test('a stream read again after everyone left starts over', async () => {
		await ticks(3);
		const again = await ticks(1);
		assert.deepEqual(again.values, [{ n: 0 }]);
	});

	test('a change is never shared: asked for twice, it runs twice', async () => {
		const restart = () => collect(gate, { who: agent.conversation, owner: agent, name: 'caps/act/restart' });
		const runs = await Promise.all([restart(), restart()]);
		assert.deepEqual(runs.map((run) => run.values), [[{ restarted: true }], [{ restarted: true }]]);
		assert.equal(prompts.length, 2);
		assert.equal(gate.shared.size, 0);
	});

	test('each reader of a shared run is checked and tainted on its own', async () => {
		const outsider = agents.create('outsider', []);
		const inside = ticks(5);
		const outside = await collect(gate, { who: outsider.conversation, owner: outsider, name: 'caps/live/ticks', maxValues: 1 });
		const insideRun = await inside;
		assert.equal(outside.ending.kind, 'failed');
		assert.deepEqual(outside.values, []);
		assert.ok(insideRun.read.sources.includes('live/ticks'));
		assert.equal(outside.read.sources.length, 0);
	});
});

describe('inferred kinds', () => {
	const counter = (name: string) => (globalThis as unknown as Record<string, { count: number } | undefined>)[name]?.count ?? 0;
	const read = (name: string, maxValues: number) =>
		collect(gate, { who: agent.conversation, owner: agent, name: `caps/${name}`, maxValues, limit: 5000 });
	/** What a run said it gives once it started, as the time limit hears it. */
	async function startedAs(name: string): Promise<string> {
		const opened = gate.resolve(USER, agent, name).open(undefined, Run.startedBy(USER));
		const reading = opened.signals.subscribe();
		const shape = await opened.started;
		reading.unsubscribe();
		return shape.gives;
	}

	test('the loader reads one, many or none from gives', () => {
		assert.equal(caps.get('secret/shares')!.gives, 'one');
		assert.equal(caps.get('live/ticks')!.gives, 'many');
		assert.equal(caps.get('live/quotes')!.gives, 'many');
		assert.equal(caps.get('live/alerts')!.gives, 'many');
		assert.equal(caps.get('live/mistaken')!.gives, 'many');
		assert.equal(caps.get('act/note')!.gives, 'none');
	});

	test('a polling run gives its values, and leaving ends it through its signal', async () => {
		const run = await read('live/quotes', 3);
		assert.deepEqual(run.values, [{ price: 100 }, { price: 101 }, { price: 102 }]);
		assert.equal(run.ending.kind, 'complete');
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(counter('__quotesOpen'), 0);
	});

	test('an event emitter read with on() gives its events, and leaving ends it', async () => {
		const run = await read('live/alerts', 2);
		assert.deepEqual(run.values, [{ level: 'info' }, { level: 'warn' }]);
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(counter('__alertsOpen'), 0);
	});

	test('a run that rejects because its signal aborted has ended, not failed', async () => {
		const controller = new AbortController();
		const values = invoke(caps.get('live/alerts')!.capability, undefined, controller.signal);
		assert.deepEqual((await values.next()).value, { level: 'info' });
		// Waiting inside on() for the next alert, which the abort rejects with an AbortError.
		const waiting = values.next();
		controller.abort();
		assert.deepEqual(await waiting, { done: true, value: undefined });
		assert.equal(counter('__alertsOpen'), 0);

		const timed = await collect(gate, { who: agent.conversation, owner: agent, name: 'caps/live/quotes', maxValues: 1000, limit: { one: 1000, many: 60 } });
		assert.equal(timed.ending.kind, 'timed-out');
		assert.ok(timed.values.length > 1);
	});

	test('a run that returns the other kind than its gives says fails, saying why', async () => {
		const run = await read('live/mistaken', 1);
		assert.equal(run.ending.kind, 'failed');
		assert.match(String(failureOf(run)), /gives is "many", so run must return an async iterable/);
	});

	test('a program awaits a capability that gives one value and iterates one that gives many', async () => {
		await program(
			'both',
			`import shares from 'caps/secret/shares';
import quotes from 'caps/live/quotes';
export default async function* () {
  const { shares: list } = await shares();
  for await (const quote of quotes()) { yield list.length + quote.price; }
}`,
		);
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'both', maxValues: 2 });
		assert.deepEqual(run.values, [102, 103]);
	});

	test('a capability call works as a Promise: then, catch and finally', async () => {
		await program(
			'chained',
			`import shares from 'caps/secret/shares';
import send from 'caps/out/send';
export default async function () {
  let settled = false;
  const count = await shares().then((s) => s.shares.length).finally(() => { settled = true; });
  const refused = await send({ text: 'x' }).catch(() => 'refused');
  return { count, settled, refused };
}`,
		);
		reply.answer = (approval) => (approval.text.includes('send') ? 'no' : 'once');
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'chained' });
		assert.deepEqual(run.values, [{ count: 2, settled: true, refused: 'refused' }]);
	});

	test('awaiting a capability that gives many is a type error', async () => {
		const result = await agent.programs.save('wrong-await', `import quotes from 'caps/live/quotes';\nexport default async function () { return (await quotes()).price; }`);
		assert.equal(result.ok, false);
	});

	test('a program says it gives many as soon as it starts', async () => {
		await program('one', `export default async () => 7;`);
		await program('many', `export default async function* () { yield 1; yield 2; }`);
		assert.deepEqual((await collect(gate, { who: USER, owner: agent, name: 'one' })).values, [7]);
		assert.deepEqual((await collect(gate, { who: USER, owner: agent, name: 'many', maxValues: 5 })).values, [1, 2]);
		assert.equal(await startedAs('one'), 'one');
		assert.equal(await startedAs('many'), 'many');
	});

	test('call, values and capability() are gone: a program that imports one is told what to write', async () => {
		const result = await agent.programs.save('old-style', `import { call } from 'a-jit';\nimport shares from 'caps/secret/shares';\nexport default async () => call(shares);`);
		assert.ok(!result.ok);
		assert.match(result.errors, /Capabilities are functions/);
	});

	test('a plain-function program that returns a capability call streams it', async () => {
		await program('relay', `import quotes from 'caps/live/quotes';\nexport default () => quotes();`);
		assert.equal(await startedAs('relay'), 'many');
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'relay', maxValues: 2 });
		assert.deepEqual(run.values, [{ price: 100 }, { price: 101 }]);
	});
});

describe('RxJS programs', () => {
	test('a program may return an Observable over capabilities', async () => {
		await program(
			'merged',
			`import { combineLatest, map, take } from 'rxjs';
import ticks from 'caps/live/ticks';
import quotes from 'caps/live/quotes';
export default () => combineLatest({ tick: ticks(), quote: quotes() }).pipe(map(({ tick, quote }) => tick.n + quote.price), take(3));`,
		);
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'merged', maxValues: 5 });
		assert.equal(run.ending.kind, 'complete', String(failureOf(run)));
		assert.equal(run.values.length, 3);
		assert.ok(run.values.every((value) => typeof value === 'number'));
	});

	test('time operators work: the sandbox has timers in RxJS mode', async () => {
		await program('counted', `import { interval, map, take } from 'rxjs';\nexport default () => interval(10).pipe(map((n) => n * 2), take(3));`);
		const run = await collect(gate, { who: USER, owner: agent, name: 'counted', maxValues: 5 });
		assert.deepEqual(run.values, [0, 2, 4]);
	});

	test('a request capability is a promise RxJS reads as one value', async () => {
		await program('share-count', `import { from, map } from 'rxjs';\nimport shares from 'caps/secret/shares';\nexport default () => from(shares()).pipe(map((s) => s.shares.length));`);
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'share-count', maxValues: 5 });
		assert.deepEqual(run.values, [2]);
		assert.equal(run.read.sensitive, true);
	});

	test('an Observable exported as it is runs, and a view of it is typed by what it emits', async () => {
		await program('bare', `import { from, map, take } from 'rxjs';\nimport ticks from 'caps/live/ticks';\nexport default from(ticks()).pipe(map((t) => ({ doubled: t.n * 2 })), take(2));`);
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'bare', maxValues: 5 });
		assert.deepEqual(run.values, [{ doubled: 0 }, { doubled: 2 }]);
		const view = await agent.programs.checkView('bare', `export default function View({ latest }: ViewProps) { return <div>{latest?.doubled}</div>; }`);
		assert.ok(view.ok, view.ok ? '' : view.errors);
	});

	test('a view of a program returning an Observable is typed by what it emits', async () => {
		await program('emits', `import { from, map } from 'rxjs';\nimport ticks from 'caps/live/ticks';\nexport default () => from(ticks()).pipe(map((t) => ({ doubled: t.n * 2 })));`);
		const view = await agent.programs.checkView('emits', `export default function View({ latest }: ViewProps) { return <div>{latest?.doubled}</div>; }`);
		assert.ok(view.ok, view.ok ? '' : view.errors);
	});
});

describe('gives none', () => {
	const notes = () => (globalThis as unknown as Record<string, { notes: string[] }>).__notes!.notes;
	test('an action has no output, and running it gives nothing', async () => {
		const note = caps.get('act/note')!;
		assert.equal(note.capability.output, undefined);
		assert.equal(note.schemas.output, undefined);
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'caps/act/note', input: { text: 'direct' } });
		assert.equal(run.ending.kind, 'complete', String(failureOf(run)));
		assert.deepEqual(run.values, []);
		assert.equal(run.gives, 'none');
		assert.ok(notes().includes('direct'));
	});

	test('a program awaits an action for nothing, and gives none when it returns nothing', async () => {
		await program('jot', `import note from 'caps/act/note';\nexport default async () => { const nothing: void = await note({ text: 'from a program' }); return nothing; };`);
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'jot' });
		assert.equal(run.ending.kind, 'complete', String(failureOf(run)));
		assert.equal(run.gives, 'none');
		assert.ok(notes().includes('from a program'));
	});

	test('a stream that ends empty still gives many, not none', async () => {
		await program('empty', `export default async function* () {}`);
		const run = await collect(gate, { who: USER, owner: agent, name: 'empty' });
		assert.deepEqual(run.values, []);
		assert.equal(run.gives, 'many');
	});

	test('an action asked for twice happens twice: its runs are never shared', async () => {
		const before = notes().length;
		await program('twice', `import note from 'caps/act/note';\nexport default async () => { await Promise.all([note({ text: 'same' }), note({ text: 'same' })]); };`);
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'twice' });
		assert.equal(run.ending.kind, 'complete', String(failureOf(run)));
		assert.equal(notes().length, before + 2);
	});

	test('an action changes something unless it says otherwise, so it asks first', async () => {
		assert.equal(caps.get('act/chime')!.capability.effect, 'mutating');
		reply.answer = () => 'no';
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'caps/act/chime' });
		assert.equal(run.ending.kind, 'failed');
		assert.equal(prompts.length, 1);
	});

	test('a view of something that gives nothing fails the typecheck, with what to do instead', async () => {
		const view = `export default function View({ latest }: ViewProps) { return <div>{String(latest)}</div>; }`;
		const ofAction = await agent.programs.checkView('caps/act/note', view);
		assert.ok(!ofAction.ok);
		assert.match(ofAction.errors, /gives nothing, so a view has nothing to show/);

		await program('silent', `export default async () => {};`);
		const ofProgram = await agent.programs.checkView('silent', view);
		assert.ok(!ofProgram.ok);
		assert.match(ofProgram.errors, /gives nothing, so a view has nothing to show/);
	});
});

describe('a fast stream into a slow program', () => {
	const flood = () => (globalThis as unknown as Record<string, { given: number; open: number }>).__flood!;

	test('stays within the queue\'s bound: the run fails, saying why, and the stream is stopped', async () => {
		await program('slow', `import { sleep } from 'a-jit';\nimport flood from 'caps/live/flood';\nexport default async function* () { for await (const value of flood()) { await sleep(20); yield value.n; } }`);
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'slow', maxValues: 500, limit: 5000 });
		assert.equal(run.ending.kind, 'failed');
		assert.match(String(failureOf(run)), /caps\/live\/flood gave values faster than the program read them/);
		await new Promise((resolve) => setTimeout(resolve, 30));
		assert.equal(flood().open, 0, 'the stream was stopped');
		assert.ok(flood().given < 5000, `the stream ran on to ${flood().given} values`);
	});

	test('a program that keeps up reads every value', async () => {
		await program('keeps-up', `import { from, take, toArray } from 'rxjs';\nimport flood from 'caps/live/flood';\nexport default () => from(flood()).pipe(take(3000), toArray());`);
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'keeps-up', limit: 5000 });
		assert.equal(run.ending.kind, 'complete', String(failureOf(run)));
		const values = run.values[0] as { n: number }[];
		assert.equal(values.length, 3000);
		assert.ok(values.every((value, index) => value.n === index), 'in order, none missing');
	});
});

describe('what a save records', () => {
	const shape = (name: string) => gate.resolve(agent, agent, name).shape;

	test('what a program gives is known before it runs, from its types', async () => {
		await program('r-one', `export default async () => 7;`);
		await program('r-many', `export default async function* () { yield 1; }`);
		await program('r-observable', `import { from } from 'rxjs';\nimport ticks from 'caps/live/ticks';\nexport default () => from(ticks());`);
		await program('r-bare', `import { of } from 'rxjs';\nexport default of(1, 2);`);
		await program('r-none', `export default async () => {};`);
		assert.equal(shape('r-one')?.gives, 'one');
		assert.equal(shape('r-many')?.gives, 'many');
		assert.equal(shape('r-observable')?.gives, 'many');
		assert.equal(shape('r-bare')?.gives, 'many');
		assert.equal(shape('r-none')?.gives, 'none');
	});

	test('the schemas it declares are recorded without calling it', async () => {
		const called = `(globalThis as any).__called = true;`;
		await program('r-declared', `import { z } from 'zod';\nexport const input = z.object({ n: z.number() });\nexport const output = z.number();\nexport default async ({ n }: z.infer<typeof input>) => { ${called} return n * 2; };`);
		assert.equal(shape('r-declared')?.schema, 'input: z.object({\n  n: z.number(),\n})\noutput: z.number()');
		assert.equal((globalThis as Record<string, unknown>).__called, undefined);
		await program('r-plain', `export default async () => 1;`);
		assert.equal(shape('r-plain')?.schema, undefined);
	});

	test('a kind the types do not say is left out, and a broken program has no shape', async () => {
		await program('r-any', `export default (x: any) => x;`);
		assert.equal(shape('r-any'), undefined);
		const broken = await agent.programs.save('r-broken', `export default async () => missing;`);
		assert.ok(!broken.ok);
		assert.equal(shape('r-broken'), undefined);
	});

	test('saving again replaces what was recorded', async () => {
		await program('r-changes', `export default async () => 1;`);
		assert.equal(shape('r-changes')?.gives, 'one');
		await program('r-changes', `export default async function* () { yield 1; }`);
		assert.equal(shape('r-changes')?.gives, 'many');
	});

	test('the working files of a save are not programs', async () => {
		await program('r-listed', `export default async () => 1;`);
		assert.ok(!(await agent.programs.list()).some((name) => name.includes('kind')));
		const importing = await agent.programs.save('r-imports-probe', `import { kind } from './r-listed.kind';\nexport default async () => kind;`);
		assert.ok(!importing.ok);
	});
});

describe('delivering to an agent', () => {
	test('output the agent may read is delivered, and its conversation then holds it', async () => {
		agent.setPolicy({ readSensitive: 'allow' });
		const delivery = await deliver(gate, agent, { name: 'caps/secret/shares' });
		assert.equal(delivery.kind, 'output');
		assert.equal(agent.conversation.holds.sensitive, true);
	});

	test('a run it may not read is withheld the same way whether it returned, threw or gave nothing', async () => {
		agent.setPolicy({ readSensitive: 'deny' });
		await program('d-returns', `import shares from 'caps/secret/shares';\nexport default async () => (await shares()).shares.length;`);
		await program('d-throws', `import shares from 'caps/secret/shares';\nexport default async () => { throw new Error('LEAK ' + (await shares()).shares.length); };`);
		await program('d-nothing', `import shares from 'caps/secret/shares';\nexport default async () => { await shares(); };`);
		const deliveries = [];
		for (const name of ['d-returns', 'd-throws', 'd-nothing']) {
			deliveries.push(JSON.stringify(await deliver(gate, agent, { name })));
		}
		assert.match(deliveries[0]!, /"kind":"withheld"/);
		assert.equal(new Set(deliveries).size, 1, deliveries.join('\n'));
		assert.equal(agent.conversation.holds.sources.length, 0, 'a withheld run adds nothing to the conversation');
		assert.equal(prompts.length, 0);
	});

	test('a withheld run carries the schemas recorded at save, even when it fails before it starts', async () => {
		agent.setPolicy({ readSensitive: 'deny' });
		const declared = `import { z } from 'zod';\nexport const output = z.number();\nimport shares from 'caps/secret/shares';`;
		await program('d-declared', `${declared}\nexport default async () => (await shares()).shares.length;`);
		const delivery = await deliver(gate, agent, { name: 'd-declared' });
		assert.deepEqual(delivery.kind === 'withheld' && delivery.schema, 'output: z.number()');
	});

	test('a readable failure is delivered as the error, and something done as done', async () => {
		const failed = await deliver(gate, agent, { name: 'no-such-program' });
		assert.equal(failed.kind, 'failed');
		const done = await deliver(gate, agent, { name: 'caps/act/note', input: { text: 'delivered' } });
		assert.deepEqual(done, { kind: 'done' });
	});
});
