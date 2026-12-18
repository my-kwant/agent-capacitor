import assert from 'node:assert/strict';
import { mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { Agents, DEFAULT_POLICY, HEADLESS, Gate, loadCaps, memoryStore, Labels, NO_RECORD, sqliteStore, type AgentRecord, type Store, type Table, collect } from '../src/index.ts';

// What is remembered about agents is in a store, which only the registry
// (`Agents`) reads and writes: a second implementation can persist it, and two
// registries share nothing unless they are given the same one.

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
const POLICY = { ...DEFAULT_POLICY, readSensitive: 'allow' as const };
/** A registry over `store` with its homes under `home`, and the agent every test uses. */
const registry = (home: string, store: Store) => new Agents(caps, homes(home), store);
const newAgent = (agents: Agents) => agents.create('tester', ['secret', 'out'], POLICY);
const gate = new Gate(caps, HEADLESS);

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
		declassifications: recorded('declassifications', memory.declassifications),
		contexts: recorded('contexts', memory.contexts),
		conversations: recorded('conversations', memory.conversations),
		programs: recorded('programs', memory.programs),
		authored: recorded('authored', memory.authored),
	};
	return { store, writes };
}

for (const [where, newStore] of IMPLEMENTATIONS) {
describe(`the store, ${where}`, () => {
	test('two registries in one process have their own homes, agents and broken programs', async () => {
		const first = registry('first', newStore());
		const second = registry('second', newStore());
		const agent = newAgent(first);

		const broken = await agent.programs.save('p', `export default async () => missing;`);
		assert.ok(!broken.ok);
		assert.equal(agent.programs.isBroken('p'), true);

		assert.equal(second.has(agent.name), false);
		const namesake = newAgent(second);
		assert.equal(namesake.programs.isBroken('p'), false);
		assert.equal(await namesake.programs.read('p'), undefined);
		assert.deepEqual(await agent.programs.list(), ['p']);
	});

	test('a second registry on the same store picks up agents, rules, and what conversations hold', async () => {
		const store = newStore();
		const agent = newAgent(registry('shared', store));
		agent.rules.set('secret/shares', 'read', 'deny');
		agent.conversation.receive(Labels.of('secret/salary', { sensitive: true }));

		const restored = registry('shared', store).get(agent.name)!;
		assert.deepEqual(restored.groups, agent.groups);
		assert.equal(restored.ruleFor('secret/shares', 'read'), 'deny');
		assert.deepEqual(restored.conversation.holds, Labels.of('secret/salary', { sensitive: true }));
		// Holding private data, an outside call asks, and HEADLESS refuses.
		const run = await collect(gate, { who: restored.conversation, owner: restored, name: 'caps/out/ping' });
		assert.equal(run.ending.kind, 'failed');
	});

	test('a second registry on the same store knows what each program was written from', async () => {
		const store = newStore();
		const agent = newAgent(registry('authored', store));
		agent.conversation.receive(Labels.of('secret/salary', { sensitive: true }));
		assert.ok((await agent.programs.save('kept', `export default async () => 184000;`)).ok);
		agent.conversation.startFresh();

		const restored = registry('authored', store).get(agent.name)!;
		assert.deepEqual(restored.conversation.holds.sources, []);
		assert.deepEqual(restored.programs.labelsOf('kept'), Labels.of('secret/salary', { sensitive: true }));
	});

	test('every change reaches the store as a write', async () => {
		const { store, writes } = recordingStore(newStore());
		const agent = newAgent(registry('recorded', store));
		agent.setPolicy({ read: 'ask' });
		agent.rules.set('secret/shares', 'read', 'ask');
		agent.conversation.receive(Labels.of('secret/salary', { sensitive: true }));
		agent.conversation.keep([{ role: 'user', content: 'hello' }]);
		await agent.programs.save('bad', `export default async () => missing;`);
		await agent.programs.save('bad', `export default async () => 1;`);
		agent.conversation.startFresh();

		assert.deepEqual(writes, [
			'set agents/tester',
			'set agents/tester',
			'set overrides/tester',
			'set contexts/tester',
			'set conversations/tester',
			// Each save: cautious labels before the file is written, exact ones after the check.
			'set authored/tester/bad',
			'set authored/tester/bad',
			'set programs/tester/bad',
			'set authored/tester/bad',
			'set authored/tester/bad',
			'set programs/tester/bad',
			'delete conversations/tester',
			'delete contexts/tester',
		]);
	});

	test('asking an agent what it holds, reaches or may do writes nothing', () => {
		const { store, writes } = recordingStore(newStore());
		const agent = newAgent(registry('read-only', store));
		writes.length = 0;
		void agent.conversation.holds;
		void agent.conversation.messages;
		agent.capabilities();
		agent.ruleFor('secret/shares', 'read');
		assert.deepEqual(writes, []);
	});

	test('starting fresh clears the messages and what they held together', () => {
		const agent = newAgent(registry('fresh', newStore()));
		agent.conversation.receive(Labels.of('mail/search', { untrusted: true }));
		agent.conversation.keep([{ role: 'user', content: 'read this page' }]);
		agent.conversation.startFresh();
		assert.deepEqual(agent.conversation.messages, []);
		assert.deepEqual(agent.conversation.holds.sources, []);
	});
});
}

describe('the SQLite store', () => {
	test('a row from before labels were kept by source gives each source all of them', () => {
		const path = newFile();
		sqliteStore(path).close();
		const database = new DatabaseSync(path);
		const put = (name: string, value: unknown) => database.prepare('INSERT INTO records VALUES (?, ?, ?)').run('contexts', name, JSON.stringify(value));
		put('mixed', { labels: ['sensitive', 'untrusted'], sources: ['secret/salary', 'live/headlines'] });
		put('plain', { labels: [], sources: ['live/ticks'] });
		put('unnamed', { labels: ['sensitive'], sources: [] });
		put('empty', { labels: [], sources: [] });
		database.close();

		const { contexts, close } = sqliteStore(path);
		const both = { sensitive: true, untrusted: true };
		assert.deepEqual(contexts.get('mixed'), Labels.of('secret/salary', both).plus(Labels.of('live/headlines', both)));
		assert.deepEqual(contexts.get('plain'), Labels.of('live/ticks'));
		assert.deepEqual(contexts.get('unnamed'), Labels.of(NO_RECORD, { sensitive: true }));
		assert.deepEqual(contexts.get('empty'), Labels.none);
		close();
	});

	test('what it was told is there when the file is opened again', async () => {
		const path = newFile();
		const store = sqliteStore(path);
		const agent = newAgent(registry('reopened', store));
		agent.rules.set('secret/shares', 'read', 'deny');
		agent.conversation.receive(Labels.of('secret/salary', { sensitive: true }));
		agent.conversation.keep([{ role: 'user', content: 'hello' }]);
		await agent.programs.save('bad', `export default async () => missing;`);
		store.close();

		const reopened = sqliteStore(path);
		const restored = registry('reopened', reopened).get(agent.name)!;
		assert.deepEqual(restored.policy, POLICY);
		assert.equal(restored.ruleFor('secret/shares', 'read'), 'deny');
		assert.deepEqual(restored.conversation.holds, Labels.of('secret/salary', { sensitive: true }));
		assert.deepEqual(restored.conversation.messages, [{ role: 'user', content: 'hello' }]);
		assert.equal(restored.programs.isBroken('bad'), true);
		assert.ok(restored.capabilities().length > 0);
		reopened.close();
	});

	test('a value changed in place is stored once it is set again, and not before', () => {
		const path = newFile();
		const store = sqliteStore(path);
		const agent: AgentRecord = { name: 'tester', groups: ['secret'], policy: { ...DEFAULT_POLICY } };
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
