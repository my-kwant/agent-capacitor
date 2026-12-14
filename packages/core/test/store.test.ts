import assert from 'node:assert/strict';
import { mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { DEFAULT_POLICY, HEADLESS, Runtime, USER, asAgent, loadCaps, memoryStore, newTaint, sqliteStore, type Agent, type Store, type Table } from '../src/index.ts';

// What phase 5 promises: a runtime keeps what it remembers in its store, so a
// second implementation can persist it, and two runtimes share nothing unless
// they are given the same one.

const CAPS = join(import.meta.dirname, 'fixtures', 'caps');
const HOMES = join(import.meta.dirname, '..', '..', '..', '.proto-home', `store-test-${process.pid}`);
const homes = (name: string) => ({ caps: CAPS, homes: join(HOMES, name) });
after(() => rm(HOMES, { recursive: true, force: true }));
await mkdir(HOMES, { recursive: true });

/** Both implementations must behave the same. Each call gives a new, empty store. */
let files = 0;
const newFile = () => join(HOMES, `store-${files++}.sqlite`);
const IMPLEMENTATIONS: [string, () => Store][] = [
	['in memory', memoryStore],
	['in SQLite', () => sqliteStore(newFile())],
];

const caps = await loadCaps(CAPS);
const newAgent = (): Agent => ({ name: 'tester', groups: ['secret', 'out'], policy: { ...DEFAULT_POLICY, readSensitive: 'allow' } });

/** A store that notes every write, as one on disk would have to see it. */
function recordingStore(memory: Store): { store: Store; writes: string[] } {
	const writes: string[] = [];
	const recorded = <Value>(tableName: string, table: Table<Value>): Table<Value> => ({
		get: (name) => table.get(name),
		has: (name) => table.has(name),
		keys: () => table.keys(),
		values: () => table.values(),
		get size() {
			return table.size;
		},
		set(name, value) {
			writes.push(`set ${tableName}/${name}`);
			table.set(name, value);
		},
		delete(name) {
			writes.push(`delete ${tableName}/${name}`);
			table.delete(name);
		},
	});
	const store: Store = {
		agents: recorded('agents', memory.agents),
		overrides: recorded('overrides', memory.overrides),
		contexts: recorded('contexts', memory.contexts),
		conversations: recorded('conversations', memory.conversations),
		brokenPrograms: recorded('brokenPrograms', memory.brokenPrograms),
	};
	return { store, writes };
}

for (const [where, newStore] of IMPLEMENTATIONS) {
describe(`the store, ${where}`, () => {
	test('two runtimes in one process have their own homes, agents and broken programs', async () => {
		const first = new Runtime(caps, HEADLESS, homes('first'), newStore());
		const second = new Runtime(caps, HEADLESS, homes('second'), newStore());
		const agent = newAgent();
		first.agents.set(agent.name, agent);

		const broken = await first.programs.save(agent.name, agent.groups, 'p', `export default async () => missing;`);
		assert.ok(!broken.ok);
		assert.equal(first.programs.isBroken(agent.name, 'p'), true);

		assert.equal(second.agents.has(agent.name), false);
		assert.equal(second.programs.isBroken(agent.name, 'p'), false);
		assert.equal(await second.programs.read(agent.name, 'p'), undefined);
		assert.deepEqual(await first.programs.list(agent.name), ['p']);
	});

	test('a second runtime on the same store picks up agents, rules, and what conversations hold', async () => {
		const store = newStore();
		const first = new Runtime(caps, HEADLESS, homes('shared'), store);
		const agent = newAgent();
		first.agents.set(agent.name, agent);
		first.overrides.set(agent.name, 'secret/shares', 'read', 'deny');
		const taint = newTaint();
		taint.labels.add('sensitive');
		taint.caps.add('secret/salary');
		first.absorb(agent, taint);

		const second = new Runtime(caps, HEADLESS, homes('shared'), store);
		assert.equal(second.agents.get(agent.name), agent);
		assert.equal(second.decide(agent, 'secret/shares', 'read'), 'deny');
		assert.deepEqual([...second.contextOf(agent).labels], ['sensitive']);
		// Holding private data, an outside call asks, and HEADLESS refuses.
		const run = await second.collect({ who: asAgent(agent), owner: agent.name, name: 'caps/out/ping' });
		assert.equal(run.ending.kind, 'failed');
	});

	test('every change reaches the store as a write', async () => {
		const { store, writes } = recordingStore(newStore());
		const runtime = new Runtime(caps, HEADLESS, homes('recorded'), store);
		const agent = newAgent();
		runtime.agents.set(agent.name, agent);
		runtime.overrides.set(agent.name, 'secret/shares', 'read', 'ask');
		const taint = newTaint();
		taint.labels.add('sensitive');
		runtime.absorb(agent, taint);
		await runtime.programs.save(agent.name, agent.groups, 'bad', `export default async () => missing;`);
		await runtime.programs.save(agent.name, agent.groups, 'bad', `export default async () => 1;`);
		runtime.startFresh(agent.name);

		assert.deepEqual(writes, [
			'set agents/tester',
			'set overrides/tester',
			'set contexts/tester',
			'set brokenPrograms/tester/bad',
			'delete brokenPrograms/tester/bad',
			'delete contexts/tester',
		]);
	});

	test('reading what a conversation holds writes nothing', () => {
		const { store, writes } = recordingStore(newStore());
		const runtime = new Runtime(caps, HEADLESS, homes('read-only'), store);
		const agent = newAgent();
		runtime.agents.set(agent.name, agent);
		writes.length = 0;
		runtime.contextOf(agent);
		runtime.capsFor(USER);
		assert.deepEqual(writes, []);
	});
});
}

describe('the SQLite store', () => {
	test('what it was told is there when the file is opened again', async () => {
		const path = newFile();
		const store = sqliteStore(path);
		const runtime = new Runtime(caps, HEADLESS, homes('reopened'), store);
		const agent = newAgent();
		runtime.agents.set(agent.name, agent);
		runtime.overrides.set(agent.name, 'secret/shares', 'read', 'deny');
		const taint = newTaint();
		taint.labels.add('sensitive');
		taint.caps.add('secret/salary');
		runtime.absorb(agent, taint);
		store.conversations.set(agent.name, [{ role: 'user', content: 'hello' }]);
		await runtime.programs.save(agent.name, agent.groups, 'bad', `export default async () => missing;`);
		store.close();

		const reopened = sqliteStore(path);
		const later = new Runtime(caps, HEADLESS, homes('reopened'), reopened);
		const restored = later.agents.get(agent.name)!;
		assert.deepEqual(restored, agent);
		assert.equal(later.decide(restored, 'secret/shares', 'read'), 'deny');
		assert.deepEqual(later.contextOf(restored), { labels: new Set(['sensitive']), sources: new Set(['secret/salary']) });
		assert.deepEqual(reopened.conversations.get(agent.name), [{ role: 'user', content: 'hello' }]);
		assert.equal(later.programs.isBroken(agent.name, 'bad'), true);
		// The restored agent is one the runtime holds: it still reaches its capabilities.
		assert.ok(later.capsFor(asAgent(restored)).length > 0);
		reopened.close();
	});

	test('a value changed in place is stored once it is set again, and not before', () => {
		const path = newFile();
		const store = sqliteStore(path);
		const agent = newAgent();
		store.agents.set(agent.name, agent);
		agent.policy.read = 'deny';
		store.close();
		const unsaved = sqliteStore(path);
		assert.equal(unsaved.agents.get(agent.name)!.policy.read, 'allow');
		const held = unsaved.agents.get(agent.name)!;
		held.policy.read = 'deny';
		unsaved.agents.set(held.name, held);
		unsaved.close();
		const saved = sqliteStore(path);
		assert.equal(saved.agents.get(agent.name)!.policy.read, 'deny');
		saved.close();
	});

	test('a deleted record is gone when the file is opened again', () => {
		const path = newFile();
		const store = sqliteStore(path);
		store.conversations.set('tester', [{ role: 'user', content: 'private' }]);
		store.conversations.delete('tester');
		store.close();
		const reopened = sqliteStore(path);
		assert.equal(reopened.conversations.has('tester'), false);
		reopened.close();
	});

	test('its file is readable by its owner only', async () => {
		const path = newFile();
		sqliteStore(path).close();
		assert.equal((await stat(path)).mode & 0o777, 0o600);
	});
});
