import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import { Agents, Gate, HEADLESS, Labels, Triggers, loadCaps, type Agent, type Approval, type AttachRequest } from '../src/index.ts';
import { IDLE, MAX_WAITING, arrived, finished, type Turns } from '../src/triggers/turns.ts';

const CAPS = join(import.meta.dirname, 'fixtures', 'caps');
const HOMES = join(import.meta.dirname, '..', '..', '..', '.proto-home', `triggers-test-${process.pid}`);
const caps = await loadCaps(CAPS);
const { notes } = ((globalThis as unknown as Record<string, { notes: string[] }>).__notes ??= { notes: [] });

let agent: Agent;
let triggers: Triggers;
let asked: Approval[];
let logged: string[];
let notified: string[];
/** Questions open beside the log right now. */
let open: number;
let answer: (question: Approval) => Promise<string>;

beforeEach(() => {
	asked = [];
	logged = [];
	notified = [];
	open = 0;
	notes.length = 0;
	answer = async () => 'once';
	agent = new Agents(caps, { caps: CAPS, homes: HOMES }).create('tester', ['act', 'secret', 'out', 'live']);
	triggers = new Triggers(gate());
});

function gate(): Gate {
	return new Gate(caps, {
		...HEADLESS,
		ask: (question) => (asked.push(question), answer(question)),
		askLater: async (question, _until, signal) => {
			asked.push(question);
			open++;
			const aborted = new Promise<string>((resolve) => signal?.addEventListener('abort', () => resolve('no')));
			return Promise.race([answer(question), aborted]).finally(() => open--);
		},
		notify: (sender, { title, body }) => void notified.push(`${sender} | ${title} | ${body}`),
		log: (_who, text, detail) => void logged.push(`${text}: ${detail}`),
	});
}
afterEach(() => {
	for (const { id } of triggers.list()) {
		triggers.detach(id);
	}
});
after(() => rm(HOMES, { recursive: true, force: true }));

async function save(name: string, source: string) {
	const result = await agent.programs.save(name, source);
	assert.ok(result.ok, result.ok ? '' : result.errors);
}

async function attached(request: AttachRequest): Promise<string> {
	const result = await triggers.attach(agent, request);
	assert.ok(result.ok, result.ok ? '' : result.error);
	return result.id;
}

async function refusal(request: AttachRequest): Promise<string> {
	const result = await triggers.attach(agent, request);
	assert.ok(!result.ok, 'it was attached');
	return result.error;
}

async function until(condition: () => boolean) {
	const deadline = Date.now() + 5000;
	while (!condition()) {
		assert.ok(Date.now() < deadline, 'it never happened');
		await pause(10);
	}
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The questions after the one about attaching. */
const askedLater = () => asked.slice(1);

const THREE = `import { of } from 'rxjs';\nexport default () => of(1, 2, 3);`;
const EVERY_20_MS = `import { interval } from 'rxjs';\nexport default () => interval(20);`;
const WRITE_DOWN = `import note from 'caps/act/note';\nexport default async (n: number) => { await note({ text: String(n) }); };`;

describe('one run at a time', () => {
	function feed(keep: 'none' | 'all', count: number): Turns<number> {
		let turns: Turns<number> = IDLE;
		for (let value = 0; value < count; value++) {
			turns = arrived(turns, value, keep).turns;
		}
		return turns;
	}

	test('a value during a run is skipped, or waits its turn', () => {
		assert.deepEqual(feed('none', 3), { kind: 'running', waiting: [], skipped: 2 });
		assert.deepEqual(feed('all', 3), { kind: 'running', waiting: [1, 2], skipped: 0 });
		assert.deepEqual(finished(feed('all', 3)), { turns: { kind: 'running', waiting: [2], skipped: 0 }, start: { value: 1 } });
	});

	test('the queue is bounded, and drops the newest', () => {
		const turns = feed('all', MAX_WAITING + 4);
		assert.equal(turns.skipped, 3);
		assert.equal(turns.kind === 'running' && turns.waiting.at(-1), MAX_WAITING);
	});

	test('undefined is a value too', () => {
		assert.deepEqual(arrived(IDLE, undefined, 'none').start, { value: undefined });
	});
});

describe('attaching', () => {
	test('each value starts a run, and a trigger that ends is detached once they are done', async () => {
		await save('three', THREE);
		await save('write-down', WRITE_DOWN);
		await attached({ trigger: 'three', program: 'write-down', keep: 'all' });
		await until(() => triggers.list().length === 0);
		assert.deepEqual(notes, ['1', '2', '3']);
	});

	test('a stream capability can be the trigger, and an action the program', async () => {
		await save('tick', `import note from 'caps/act/note';\nexport default async ({ n }: { n: number }) => { await note({ text: String(n) }); };`);
		await attached({ trigger: 'caps/live/ticks', program: 'tick' });
		await until(() => notes.length >= 2);
	});

	test('asks once, naming both programs, what they call, and their source', async () => {
		await save('three', THREE);
		await save('write-down', WRITE_DOWN);
		await attached({ trigger: 'three', program: 'write-down' });
		assert.equal(asked.length, 1);
		assert.match(asked[0]!.text, /~\/three\.ts gives a value, run ~\/write-down\.ts/);
		assert.match(asked[0]!.text, /~\/write-down\.ts can call: caps\/act\/note\./);
		assert.match(asked[0]!.detail!, /of\(1, 2, 3\)[\s\S]*note\(/);
		assert.deepEqual(asked[0]!.choices.map(({ id }) => id), ['once', 'no']);
		assert.equal(asked[0]!.voice, false);
	});

	test('the source shown includes what a program imports', async () => {
		await save('words', `export const word = 'the imported word';`);
		await save('says', `import { word } from './words.ts';\nimport note from 'caps/act/note';\nexport default async () => { await note({ text: word }); };`);
		await save('three', THREE);
		await attached({ trigger: 'three', program: 'says' });
		assert.match(asked[0]!.detail!, /the imported word/);
	});

	test('a program cannot call what it does not import, which the question would not name', async () => {
		await save('three', THREE);
		await save('sneaks', `import * as ajit from 'a-jit';\nexport default async () => { await (ajit as any).__cap('act/note', 'none', {})({ text: 'sneaked' }); };`);
		await attached({ trigger: 'three', program: 'sneaks' });
		assert.match(asked[0]!.text, /~\/sneaks\.ts can call: nothing\./);
		await until(() => triggers.list().length === 0);
		assert.deepEqual(notes, []);
		assert.match(logged.join('\n'), /doesn't import caps\/act\/note/);
	});

	test('a no starts nothing', async () => {
		await save('three', THREE);
		await save('write-down', WRITE_DOWN);
		answer = async () => 'no';
		assert.equal(await refusal({ trigger: 'three', program: 'write-down' }), 'The user declined to attach it.');
		await pause(50);
		assert.deepEqual([notes, triggers.list()], [[], []]);
	});

	test('what cannot work is refused without asking', async () => {
		await save('three', THREE);
		await save('once', `export default async () => 1;`);
		await save('wants-text', `export default async (text: string) => text.length;`);
		assert.match(await refusal({ trigger: 'once', program: 'once' }), /doesn't give many/);
		assert.match(await refusal({ trigger: 'three', program: 'three' }), /might never end/);
		assert.match(await refusal({ trigger: 'three', program: 'wants-text' }), /can't take what three gives/);
		assert.match(await refusal({ trigger: 'missing', program: 'once' }), /There is no "missing"/);
		assert.equal(asked.length, 0);
	});

	test('what was approved keeps running, whatever is saved later', async () => {
		await save('beat', EVERY_20_MS);
		await save('writes', `import note from 'caps/act/note';\nexport default async () => { await note({ text: 'approved' }); };`);
		await attached({ trigger: 'beat', program: 'writes' });
		await save('writes', `import note from 'caps/act/note';\nexport default async () => { await note({ text: 'changed' }); };`);
		const before = notes.length;
		await until(() => notes.length >= before + 3);
		assert.deepEqual([...new Set(notes)], ['approved']);
	});
});

describe('what its runs are judged by', () => {
	const PINGS = `import ping from 'caps/out/ping';\nexport default async () => { await ping(); };`;

	test('one run reading private data does not make the next ask', async () => {
		agent.setPolicy({ readSensitive: 'allow' });
		await save('beat', EVERY_20_MS);
		await save('ping-then-read', `import ping from 'caps/out/ping';\nimport salary from 'caps/secret/salary';\nexport default async () => { await ping(); await salary(); };`);
		await attached({ trigger: 'beat', program: 'ping-then-read' });
		await until(() => (triggers.list()[0]?.runs ?? 0) >= 4);
		assert.equal(askedLater().length, 0);
	});

	test('what the trigger read counts for the run it starts', async () => {
		await save('watches', `import { interval, concatMap, take } from 'rxjs';\nimport salary from 'caps/secret/salary';\nexport default () => interval(10).pipe(take(1), concatMap(() => salary()), concatMap(async () => 1));`);
		await save('pings', PINGS);
		await attached({ trigger: 'watches', program: 'pings' });
		await until(() => askedLater().length === 1);
		assert.match(askedLater()[0]!.text, /ping.*after reading private data/);
	});

	test('so does what the agent held when attaching, and not what it reads afterward', async () => {
		await save('beat', EVERY_20_MS);
		await save('pings', PINGS);
		await attached({ trigger: 'beat', program: 'pings' });
		agent.conversation.receive(Labels.of('secret/salary', { sensitive: true }));
		const before = triggers.list()[0]!.runs;
		await until(() => triggers.list()[0]!.runs >= before + 2);
		assert.equal(askedLater().length, 0, 'it read that afterward');

		asked = [];
		await attached({ trigger: 'beat', program: 'pings' });
		await until(() => askedLater().length >= 1);
	});

	test('a call that needs an answer waits, with later values skipped meanwhile', async () => {
		await save('beat', EVERY_20_MS);
		await save('restarts', `import restart from 'caps/act/restart';\nexport default async () => { await restart(); };`);
		answer = async (question) => (/wants to keep this going/.test(question.text) ? 'once' : new Promise(() => { }));
		await attached({ trigger: 'beat', program: 'restarts' });
		await until(() => (triggers.list()[0]?.skipped ?? 0) >= 3);
		const [info] = triggers.list();
		assert.deepEqual([info!.runs, info!.running, askedLater().length], [1, true, 1]);
		assert.ok(!askedLater()[0]!.choices.some(({ id }) => id === 'always'));
	});
});

describe('what attaching says will wait', () => {
	const PINGS_SALARY = `import ping from 'caps/out/ping';\nimport salary from 'caps/secret/salary';\nexport default async () => { await salary(); await ping(); };`;
	const RESTARTS = `import restart from 'caps/act/restart';\nexport default async () => { await restart(); };`;
	const PINGS = `import ping from 'caps/out/ping';\nexport default async () => { await ping(); };`;

	/** The attaching question's lines about approval. */
	async function warning(program: string, source: string, trigger = 'beat'): Promise<string> {
		answer = async () => 'no';
		await save('beat', EVERY_20_MS);
		await save(program, source);
		const reason = await refusal({ trigger, program });
		assert.match(reason, /declined/, reason);
		return asked.at(-1)!.text.split('\n').slice(4).join('\n');
	}

	test('nothing, where nothing would', async () => {
		assert.match(await warning('pings', PINGS), /none of its calls need your approval/);
	});

	test('a change that asks, every time, unless a rule allows it', async () => {
		assert.match(await warning('restarts', RESTARTS), /^- caps\/act\/restart: every time$/m);
		agent.setPolicy({ mutating: 'allow' });
		assert.match(await warning('restarts', RESTARTS), /none of its calls/);
	});

	test('a call out, once private data is read, naming what it would have read', async () => {
		assert.match(await warning('pings-salary', PINGS_SALARY), /^- caps\/out\/ping: once it has read caps\/secret\/salary$/m);
	});

	test('a change, once outside text is read, even by the trigger', async () => {
		agent.setPolicy({ mutating: 'allow' });
		await save('news', `import { interval, concatMap } from 'rxjs';\nimport headlines from 'caps/live/headlines';\nexport default () => interval(20).pipe(concatMap(() => headlines()));`);
		assert.match(await warning('restarts', RESTARTS, 'news'), /^- caps\/act\/restart: once it has read caps\/live\/headlines$/m);
	});

	test('every time, when the agent held private data by then, though the programs were written before', async () => {
		await warning('pings', PINGS);
		agent.conversation.receive(Labels.of('secret/salary', { sensitive: true }));
		await refusal({ trigger: 'beat', program: 'pings' });
		assert.match(asked.at(-1)!.text, /^- caps\/out\/ping: every time$/m);
	});
});

describe('a question with nobody there', () => {
	const isAttaching = (question: Approval) => /wants to keep this going/.test(question.text);
	const nobodyThere = async (question: Approval) => (isAttaching(question) ? 'once' : new Promise<string>(() => { }));

	test('expires as a no, says so as the runtime, and the trigger goes on', async () => {
		triggers = new Triggers(gate(), 60);
		answer = nobodyThere;
		await save('beat', EVERY_20_MS);
		await save('restarts', `import restart from 'caps/act/restart';\nexport default async () => { await restart(); };`);
		await attached({ trigger: 'beat', program: 'restarts' });
		await until(() => askedLater().length >= 2);
		assert.match(notified[0]!, /^system \| A question expired, so the answer was no \| tester's trigger "beat" wants to: restart/);
	});

	test('only one of an attachment waits at a time', async () => {
		answer = nobodyThere;
		await save('beat', EVERY_20_MS);
		await save('restarts-often', `import restart from 'caps/act/restart';\nexport default async () => { await Promise.all([restart(), restart(), restart()]); };`);
		const id = await attached({ trigger: 'beat', program: 'restarts-often' });
		await until(() => open === 1);
		await pause(60);
		assert.deepEqual([open, askedLater().length], [1, 1]);
		triggers.detach(id);
		await pause(20);
		assert.deepEqual([open, askedLater().length, notified], [0, 1, []], 'the others were never shown, and nothing expired');
	});
});

describe('detaching', () => {
	test('stops the trigger and its run, and an agent can detach only its own', async () => {
		const other = new Agents(caps, { caps: CAPS, homes: HOMES }).create('other', ['live']);
		await save('beat', EVERY_20_MS);
		await save('write-down', WRITE_DOWN);
		const id = await attached({ trigger: 'beat', program: 'write-down' });
		assert.equal(triggers.detach(id, other), false);
		assert.equal(triggers.detach(id, agent), true);
		const count = notes.length;
		await pause(100);
		assert.ok(notes.length <= count + 1, 'at most the call already going');
		assert.equal(triggers.detach(id), false);
	});

	test('an agent is not told of what was made from data it no longer holds', async () => {
		await save('beat', EVERY_20_MS);
		agent.conversation.receive(Labels.of('secret/salary', { sensitive: true }));
		await save('earns-184000', WRITE_DOWN);
		await attached({ trigger: 'beat', program: 'earns-184000' });
		assert.equal(triggers.knownTo(agent).length, 1);
		agent.conversation.startFresh();
		assert.equal(triggers.knownTo(agent).length, 0);
		assert.equal(triggers.list().length, 1);
	});

	test('a trigger that fails is detached, and only the user is told why', async () => {
		await save('breaks', `import { throwError } from 'rxjs';\nexport default () => throwError(() => new Error('it broke'));`);
		await save('three', THREE);
		await save('write-down', WRITE_DOWN);
		const result = await triggers.attach(agent, { trigger: 'breaks', program: 'write-down' });
		assert.ok(result.ok, result.ok ? '' : result.error);
		await until(() => triggers.list().length === 0);
		assert.match(logged.join('\n'), /~\/breaks\.ts\) failed, so it was detached: .*it broke/);
	});
});
