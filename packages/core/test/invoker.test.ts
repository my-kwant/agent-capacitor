import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after, beforeEach, describe, test } from 'node:test';
import { Agents, Gate, HEADLESS, Labels, Run, USER, collect, loadCaps, type Agent, type Approval, type Invoker } from '../src/index.ts';

const CAPS = join(import.meta.dirname, 'fixtures', 'caps');
const HOMES = join(import.meta.dirname, '..', '..', '..', '.proto-home', `invoker-test-${process.pid}`);
const caps = await loadCaps(CAPS);

let agent: Agent;
let gate: Gate;
let toUser: Approval[];

beforeEach(() => {
	toUser = [];
	agent = new Agents(caps, { caps: CAPS, homes: HOMES }).create('tester', ['act', 'secret', 'out']);
	gate = new Gate(caps, { ...HEADLESS, ask: async (question) => (toUser.push(question), 'once') });
});
after(() => rm(HOMES, { recursive: true, force: true }));

/** Acts for the agent the way a trigger would: what it holds is fixed, and it settles questions its own way. */
function actingFor(settle: Invoker['escalate'], holds = Labels.none): Invoker {
	return {
		name: 'tester, on a timer',
		sender: agent.name,
		reaches: (cap) => agent.reaches(cap),
		ruleFor: (subjectName, action) => agent.ruleFor(subjectName, action),
		rules: undefined,
		holds,
		grants: [],
		escalate: settle,
	};
}

async function save(name: string, source: string) {
	const result = await agent.programs.save(name, source);
	assert.ok(result.ok, result.ok ? '' : result.errors);
}

describe('who settles a question', () => {
	test('the invoker does, for a capability it calls and for one its program calls', async () => {
		await save('restarts', `import restart from 'caps/act/restart';\nexport default async () => restart();`);
		for (const name of ['caps/act/restart', 'restarts']) {
			const asked: Approval[] = [];
			const who = actingFor(async (question) => (asked.push(question), 'no'));
			const run = await collect(gate, { who, owner: agent, name });
			assert.equal(run.ending.kind, 'failed', name);
			assert.equal(asked.length, 1, name);
			assert.match(asked[0]!.text, /^tester, on a timer wants to: restart the box/);
		}
		assert.equal(toUser.length, 0, 'it chose not to ask the user');
	});

	test('while one waits, the call has not started and its time is not running', { timeout: 5000 }, async () => {
		let answer!: (id: string) => void;
		let asked!: () => void;
		const waiting = new Promise<void>((resolve) => (asked = resolve));
		const who = actingFor(() => (asked(), new Promise((resolve) => (answer = resolve))));
		let ended = false;
		const running = collect(gate, { who, name: 'caps/act/restart', limit: 100 }).finally(() => (ended = true));
		await waiting;
		await new Promise((resolve) => setTimeout(resolve, 250));
		assert.equal(ended, false, 'it outlived its limit');
		answer('once');
		const run = await running;
		assert.deepEqual([run.ending.kind, run.values], ['complete', [{ restarted: true }]]);
	});

	test('it is told when the run was stopped before an answer', async () => {
		let signal: AbortSignal | undefined;
		const who = actingFor((_question, _user, aborted) => ((signal = aborted), new Promise(() => { })));
		const reading = gate.resolve(who, undefined, 'caps/act/restart').open(undefined, Run.startedBy(who)).signals.subscribe();
		await new Promise((resolve) => setTimeout(resolve, 10));
		assert.equal(signal?.aborted, false);
		reading.unsubscribe();
		assert.equal(signal?.aborted, true);
	});
});

describe('what an invoker is judged by', () => {
	test('what it holds, not what its agent has read', async () => {
		agent.conversation.receive(Labels.of('secret/salary', { sensitive: true }));
		const clean = await collect(gate, { who: actingFor(async () => 'no'), name: 'caps/out/ping' });
		assert.equal(clean.ending.kind, 'complete');
		const holding = actingFor(async () => 'no', Labels.of('secret/shares', { sensitive: true }));
		assert.equal((await collect(gate, { who: holding, name: 'caps/out/ping' })).ending.kind, 'failed');
	});

	test('a run is judged as itself, whoever the name was resolved for', async () => {
		const narrow = new Agents(caps, { caps: CAPS, homes: HOMES }).create('narrow', ['secret']);
		const failures: unknown[] = [];
		const { signals } = gate.resolve(USER, undefined, 'caps/act/restart').open(undefined, Run.startedBy(narrow.conversation));
		await new Promise<void>((resolve) => signals.subscribe({ next: (signal) => void failures.push(signal.kind === 'failed' && String(signal.error)), complete: resolve }));
		assert.deepEqual(failures, ['Error: "caps/act/restart" isn\'t available to narrow.']);
		assert.equal(toUser.length, 0);
	});
});
