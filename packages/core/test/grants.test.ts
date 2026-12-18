import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after, beforeEach, describe, test } from 'node:test';
import { Agents, Gate, HEADLESS, Labels, Triggers, collect, grantFor, isGranted, loadCaps, subjectOf, type Agent, type Approval, type Grant, type Invoker } from '../src/index.ts';

const CAPS = join(import.meta.dirname, 'fixtures', 'caps');
const HOMES = join(import.meta.dirname, '..', '..', '..', '.proto-home', `grants-test-${process.pid}`);
const caps = await loadCaps(CAPS);
const wiped = ((globalThis as unknown as Record<string, { wiped: number }>).__wiped ??= { wiped: 0 });

const SALARY = Labels.of('secret/salary', { sensitive: true });
const SHARES = Labels.of('secret/shares', { sensitive: true });
const NEWS = Labels.of('live/headlines', { untrusted: true });
const SEND_SALARY: Grant = { cap: 'out/send', action: 'send', sources: ['secret/salary'] };

let agent: Agent;
let gate: Gate;
let triggers: Triggers;
let asked: Approval[];
let said: string[];
let answer: (question: Approval) => Promise<string>;

beforeEach(() => {
	asked = [];
	said = [];
	wiped.wiped = 0;
	answer = async () => 'no';
	agent = new Agents(caps, { caps: CAPS, homes: HOMES }).create('tester', ['act', 'secret', 'out', 'live']);
	const ask = (question: Approval) => (asked.push(question), answer(question));
	const askLater = (question: Approval, _until: number, signal?: AbortSignal) => {
		const aborted = new Promise<string>((resolve) => signal?.addEventListener('abort', () => resolve('no')));
		return Promise.race([ask(question), aborted]);
	};
	gate = new Gate(caps, { ...HEADLESS, ask, askLater, say: (text) => void said.push(text) });
	triggers = new Triggers(gate);
});
after(() => rm(HOMES, { recursive: true, force: true }));

const subject = (name: string) => subjectOf(caps, name)!;

describe('what a grant covers', () => {
	test('one destination, one action, and the sources it names', () => {
		const covers = (cap: string, action: 'send' | 'change', holds: Labels) => isGranted([SEND_SALARY], subject(cap), action, holds);
		assert.equal(covers('out/send', 'send', SALARY), true);
		assert.equal(covers('out/ping', 'send', SALARY), false, 'another destination');
		assert.equal(covers('out/send', 'change', SALARY), false, 'another action');
		assert.equal(covers('out/send', 'send', SHARES), false, 'another source');
		assert.equal(covers('out/send', 'send', SALARY.plus(SHARES)), false, 'mixed with another source');
		assert.equal(covers('out/send', 'send', SALARY.plus(Labels.unknown)), false, 'mixed with no record');
		assert.equal(covers('out/send', 'send', SALARY.plus(NEWS)), true, 'what is not private does not count for a send');
	});

	test('two grants do not add up to one for a mix', () => {
		const sendShares: Grant = { ...SEND_SALARY, sources: ['secret/shares'] };
		assert.equal(isGranted([SEND_SALARY, sendShares], subject('out/send'), 'send', SALARY.plus(SHARES)), false);
	});

	test('naming a capability names its projections, and not the other way round', () => {
		const names = Labels.of('secret/shares#names', { sensitive: true });
		const ofShares = grantFor(subject('out/send'), 'send', SHARES.plus(names))!;
		assert.deepEqual(ofShares.sources, ['secret/shares']);
		assert.equal(isGranted([ofShares], subject('out/send'), 'send', names), true);
		const ofNames = grantFor(subject('out/send'), 'send', names)!;
		assert.deepEqual(ofNames.sources, ['secret/shares#names']);
		assert.equal(isGranted([ofNames], subject('out/send'), 'send', SHARES), false);
	});

	test('never a destructive change, one that always needs approval, or what has no record', () => {
		for (const name of ['act/wipe', 'act/unlock']) {
			assert.equal(grantFor(subject(name), 'change', Labels.none), undefined);
			assert.equal(isGranted([{ cap: name, action: 'change', sources: [] }], subject(name), 'change', Labels.none), false, `${name}, even if one were made`);
		}
		assert.equal(grantFor(subject('out/send'), 'send', Labels.unknown), undefined);
	});
});

describe('at the gate', () => {
	function granted(holds: Labels, grants: Grant[]): Invoker {
		return {
			name: 'tester, on a timer',
			sender: agent.name,
			reaches: (cap) => agent.reaches(cap),
			ruleFor: (subjectName, action) => agent.ruleFor(subjectName, action),
			rules: undefined,
			holds,
			grants,
			escalate: (question, user) => user.ask(question),
		};
	}
	const send = async (holds: Labels) => (await collect(gate, { who: granted(holds, [SEND_SALARY]), name: 'caps/out/send', input: { text: 'x' } })).ending.kind;

	test('a granted call starts unasked, and one holding more asks', async () => {
		assert.equal(await send(SALARY), 'complete');
		assert.equal(asked.length, 0);
		assert.equal(await send(SALARY.plus(SHARES)), 'failed');
		assert.equal(asked.length, 1);
	});

	test('a deny set later still holds', async () => {
		agent.setPolicy({ send: 'deny' });
		assert.equal(await send(SALARY), 'failed');
		assert.equal(asked.length, 0);
	});

	test('a conversation has none', () => {
		assert.deepEqual(agent.conversation.grants, []);
	});
});

describe('allowing ahead when attaching', () => {
	const SENDS_SALARY = `import salary from 'caps/secret/salary';\nimport send from 'caps/out/send';\nexport default async () => { await send({ text: String((await salary()).yearlyUsd) }); };`;
	const RESTARTS = `import restart from 'caps/act/restart';\nexport default async () => { await restart(); };`;
	const WIPES = `import wipe from 'caps/act/wipe';\nexport default async () => { await wipe(); };`;
	const RESTARTS_AND_WIPES = `import restart from 'caps/act/restart';\nimport wipe from 'caps/act/wipe';\nexport default async () => { await restart(); await wipe(); };`;

	/** Attaches `source` to a timer, answers with `choice`, and returns the question. */
	async function attach(source: string, choice: string, trigger = `import { interval } from 'rxjs';\nexport default () => interval(20);`): Promise<Approval> {
		answer = async (question) => (/wants to keep this going/.test(question.text) ? choice : new Promise<string>(() => { }));
		for (const [name, text] of [['beat', trigger], ['does', source]] as const) {
			const saved = await agent.programs.save(name, text);
			assert.ok(saved.ok, saved.ok ? '' : saved.errors);
		}
		await triggers.attach(agent, { trigger: 'beat', program: 'does' });
		return asked[0]!;
	}

	async function until(condition: () => boolean) {
		const deadline = Date.now() + 5000;
		while (!condition()) {
			assert.ok(Date.now() < deadline, 'it never happened');
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
	}

	function stopAll() {
		for (const { id } of triggers.list()) {
			triggers.detach(id);
		}
	}

	const ids = (question: Approval) => question.choices.map(({ id }) => id);

	test('names the source and the destination, and then none of its runs ask', async (t) => {
		t.after(stopAll);
		const question = await attach(SENDS_SALARY, 'always');
		assert.deepEqual(ids(question), ['once', 'always', 'no']);
		assert.equal(question.voice, false);
		assert.match(question.text, /^- send what may come from private data in caps\/secret\/salary to caps\/out\/send, off your network$/m);
		await until(() => triggers.list()[0]!.runs >= 3);
		assert.equal(asked.length, 1);
		assert.match(said[0]!, /without asking, until it is detached/);
		assert.equal(triggers.list()[0]!.allowed.length, 1);
	});

	test('attaching without it asks as before', async (t) => {
		t.after(stopAll);
		await attach(SENDS_SALARY, 'once');
		await until(() => asked.length === 2);
		assert.match(asked[1]!.text, /leaves your network/);
		assert.deepEqual(triggers.list()[0]!.allowed, []);
	});

	test('is for that attachment only: the same programs attached again ask again', async (t) => {
		t.after(stopAll);
		await attach(RESTARTS, 'always');
		stopAll();
		asked = [];
		await attach(RESTARTS, 'once');
		await until(() => asked.length === 2);
	});

	test('outside text that could ask for a change is named', async () => {
		const reads = `import { interval, concatMap } from 'rxjs';\nimport headlines from 'caps/live/headlines';\nexport default () => interval(20).pipe(concatMap(() => headlines()));`;
		const question = await attach(RESTARTS, 'no', reads);
		assert.match(question.text, /^- make changes with caps\/act\/restart, even after outside text from caps\/live\/headlines that could ask for it$/m);
	});

	test('is not offered where nothing would ask, or only a destructive change would', async () => {
		assert.deepEqual(ids(await attach(WIPES, 'no')), ['once', 'no']);
		asked = [];
		agent.setPolicy({ mutating: 'allow' });
		assert.deepEqual(ids(await attach(RESTARTS, 'no')), ['once', 'no']);
	});

	test('an answer that was not offered attaches nothing', async () => {
		await attach(WIPES, 'always');
		assert.deepEqual(triggers.list(), []);
	});

	test('a destructive change beside an allowed one still asks, and does not run', async (t) => {
		t.after(stopAll);
		const question = await attach(RESTARTS_AND_WIPES, 'always');
		assert.match(question.text, /^- caps\/act\/wipe: every time$/m);
		assert.doesNotMatch(question.text, /changes with caps\/act\/wipe/);
		assert.match(question.text, /still pauses it, such as caps\/act\/wipe\.$/);
		await until(() => asked.length === 2);
		assert.match(asked[1]!.text, /may lose data: wipe the box/);
		assert.equal(wiped.wiped, 0);
	});

	test('changes nothing for the agent itself', async (t) => {
		t.after(stopAll);
		await attach(RESTARTS, 'always');
		assert.equal(agent.ruleFor('act/restart', 'change'), 'ask');
		assert.deepEqual(agent.rules.list(), []);
	});
});
