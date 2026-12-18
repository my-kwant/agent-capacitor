import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after, beforeEach, describe, test } from 'node:test';
import { Agents, DEFAULT_POLICY, Gate, HEADLESS, ITS_HARNESS, Labels, OPEN, collect, deliver, grantFor, loadCaps, memoryStore, subjectOf, type Agent, type Approval } from '../src/index.ts';
import { grantText } from '../src/triggers/trigger-receiver.ts';

// An agent a harness drives from outside: what holds for it, and what only advises.

const CAPS = join(import.meta.dirname, 'fixtures', 'caps');
const HOMES = join(import.meta.dirname, '..', '..', '..', '.proto-home', `containment-test-${process.pid}`);
const caps = await loadCaps(CAPS);

let agents: Agents;
let open: Agent;
let contained: Agent;
let gate: Gate;
let asked: Approval[];
let answer: string;

beforeEach(() => {
	asked = [];
	answer = 'once';
	agents = new Agents(caps, { caps: CAPS, homes: HOMES });
	agents.model = 'local';
	open = agents.create('outsider', ['act', 'secret', 'out'], DEFAULT_POLICY, OPEN);
	contained = agents.create('insider', ['act', 'secret', 'out']);
	gate = new Gate(caps, { ...HEADLESS, ask: async (question) => (asked.push(question), answer) });
});
after(() => rm(HOMES, { recursive: true, force: true }));

describe('an open agent', () => {
	test('holds outside text before it has run anything, and a contained one holds nothing', () => {
		assert.deepEqual(open.conversation.holds.sources, [ITS_HARNESS]);
		assert.equal(open.conversation.holds.untrusted, true);
		assert.equal(open.conversation.holds.sensitive, false);
		assert.deepEqual(contained.conversation.holds.sources, []);
	});

	test('still holds it after starting fresh, with what it read here gone', async () => {
		answer = 'once';
		await deliver(gate, open, { name: 'caps/secret/salary' });
		assert.equal(open.conversation.holds.sensitive, true);
		open.conversation.startFresh();
		assert.deepEqual(open.conversation.holds.sources, [ITS_HARNESS]);
	});

	test('asks before every change, even where its policy allows changes, and no "always" is offered', async () => {
		open.setPolicy({ mutating: 'allow' });
		contained.setPolicy({ mutating: 'allow' });

		const unasked = await collect(gate, { who: contained.conversation, owner: contained, name: 'caps/act/restart' });
		assert.equal(unasked.ending.kind, 'complete');
		assert.equal(asked.length, 0);

		const run = await collect(gate, { who: open.conversation, owner: open, name: 'caps/act/restart' });
		assert.equal(run.ending.kind, 'complete');
		assert.equal(asked.length, 1);
		assert.match(asked[0]!.text, /after reading outside text that could have asked for it/);
		assert.deepEqual(asked[0]!.choices.map((choice) => choice.id), ['once', 'no']);
	});

	test('a change it is refused does not happen', async () => {
		answer = 'no';
		const run = await collect(gate, { who: open.conversation, owner: open, name: 'caps/act/restart' });
		assert.equal(run.ending.kind, 'failed');
	});

	test('reads what its own program gives, though the program carries what its harness read', async () => {
		const saved = await open.programs.save('one', 'export default async () => ({ n: 1 });');
		assert.ok(saved.ok);
		assert.deepEqual(open.programs.labelsOf('one').sources, [ITS_HARNESS]);
		assert.deepEqual(await deliver(gate, open, { name: 'one' }), { kind: 'output', output: { n: 1 } });
		assert.equal(asked.length, 0);
	});

	test('is still asked about private data, and told it leaves the machine whatever the local model is', async () => {
		answer = 'no';
		const delivery = await deliver(gate, open, { name: 'caps/secret/salary' });
		assert.equal(delivery.kind, 'withheld');
		assert.equal(asked.length, 1);
		assert.match(asked[0]!.text, /outsider wants to read private data from secret\/salary\. Its model runs off this machine/);
		assert.equal(open.model, 'external');
		assert.equal(contained.model, 'local');
	});

	test('is still denied what its rules deny', async () => {
		open.setPolicy({ readSensitive: 'deny' });
		const delivery = await deliver(gate, open, { name: 'caps/secret/salary' });
		assert.equal(delivery.kind, 'withheld');
		assert.equal(asked.length, 0);
	});

	test('a grant ahead names its harness as where the outside text came from', () => {
		const grant = grantFor(subjectOf(caps, 'act/restart')!, 'change', open.conversation.holds)!;
		assert.deepEqual(grant.sources, [ITS_HARNESS]);
		assert.equal(grantText(grant), 'make changes with caps/act/restart, even after outside text from its own harness that could ask for it');
	});
});

describe('what a harness read', () => {
	test('is not readable by a contained agent, which has no harness', () => {
		assert.equal(contained.readRule(Labels.fromHarness), 'deny');
		assert.equal(open.readRule(Labels.fromHarness), 'allow');
	});

	test('an agent kept before there was a choice is contained', () => {
		const store = memoryStore();
		store.agents.set('old', { name: 'old', groups: ['act'], policy: DEFAULT_POLICY });
		const kept = new Agents(caps, { caps: CAPS, homes: HOMES }, store).get('old')!;
		assert.deepEqual(kept.containment, { kind: 'contained' });
		assert.deepEqual(kept.conversation.holds.sources, []);
	});

	test('an open agent is still open after a restart', () => {
		const store = memoryStore();
		new Agents(caps, { caps: CAPS, homes: HOMES }, store).create('outsider', ['act'], DEFAULT_POLICY, OPEN);
		const kept = new Agents(caps, { caps: CAPS, homes: HOMES }, store).get('outsider')!;
		assert.deepEqual(kept.containment, { kind: 'open' });
		assert.equal(kept.conversation.holds.untrusted, true);
	});
});
