import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { HEADLESS, loadCaps, type CatalogueEntry, type GateUi } from '@ajit/core';
import { callTool, createRuntime, type Runtime, type ViewPort } from '../src/index.ts';

// An agent's operations with no model and no page: what any binding gets.

const CAPS = join(import.meta.dirname, '..', '..', 'core', 'test', 'fixtures', 'caps');
const HOMES = join(import.meta.dirname, '..', '..', '..', '.proto-home', `test-runtime-${process.pid}`);
const NO_VIEWS: ViewPort = { startView: () => 'v1' };

let caps: Map<string, CatalogueEntry>;
let homes = 0;

before(async () => {
	caps = await loadCaps(CAPS);
});
after(() => rm(HOMES, { recursive: true, force: true }));

/** A runtime of its own, with one agent. `notes`: what the user was told beside the agent's lines. */
function runtimeWith(groups: string[], ui: Partial<GateUi> = {}) {
	const notes: string[] = [];
	const log: GateUi['log'] = (_who, text, detail) => void notes.push(detail ? `${text}\n${detail}` : text);
	const runtime: Runtime = createRuntime({ caps, dirs: { caps: CAPS, homes: join(HOMES, String(++homes)) }, ui: { ...HEADLESS, log, ...ui }, views: NO_VIEWS });
	runtime.agents.create('tester', groups);
	return { runtime, operations: runtime.agent('tester')!, notes };
}

describe('an agent\'s operations', () => {
	test('there are none for an agent that does not exist', () => {
		const { runtime } = runtimeWith(['secret']);
		assert.equal(runtime.agent('nobody'), undefined);
	});

	test('a run that gives nothing, and finished, says so', async () => {
		const { operations } = runtimeWith(['act']);
		const delivery = await operations.run('caps/act/note', { text: 'one' });
		assert.equal(delivery.kind, 'done');
	});

	test('a run it may not read is withheld, and worded the same as any other', async () => {
		const { operations } = runtimeWith(['secret']);
		const delivery = await operations.run('caps/secret/salary');
		assert.equal(delivery.kind, 'withheld');
		const told = (await callTool(operations, 'run_program', { name: 'caps/secret/salary' })) as { withheld: boolean; schema: string };
		assert.equal(told.withheld, true);
		assert.match(told.schema, /yearlyUsd/);
		assert.doesNotMatch(JSON.stringify(told), /184/);
	});

	test('a name that is no target is refused before anything runs', async () => {
		const { operations, notes } = runtimeWith(['secret']);
		assert.deepEqual(await operations.run('../etc/passwd'), { kind: 'refused', reason: 'Invalid name: give a program name or "caps/<group>/<name>".' });
		assert.deepEqual(await callTool(operations, 'write_program', { name: 'Not A Name', source: '' }), { error: 'Invalid name: use lowercase letters, digits and "-".' });
		assert.deepEqual(notes, []);
	});

	test('a program is saved, checked and run, and the user is told of each', async () => {
		const { operations, notes } = runtimeWith(['act']);
		assert.deepEqual(await operations.writeProgram('twice', `import note from 'caps/act/note';\nexport default async () => { await note({ text: 'a' }); await note({ text: 'b' }); return { noted: 2 }; };`), { ok: true });
		assert.deepEqual(await callTool(operations, 'run_program', { name: 'twice' }), { output: { noted: 2 } });
		assert.match(notes[0]!, /^wrote ~\/twice\.ts/);
		assert.equal(notes[1], 'running ~/twice.ts');
	});

	test('a run that fails, and may be read, tells the agent why and the user too', async () => {
		const { operations, notes } = runtimeWith(['act']);
		const told = (await callTool(operations, 'run_program', { name: 'missing' })) as { error: string };
		assert.match(told.error, /no program "missing"/);
		assert.ok(notes.some((note) => note.startsWith('run_program failed')));
	});

	test('what is not offered is not a tool', async () => {
		const { operations } = runtimeWith(['act']);
		assert.deepEqual(operations.extras, ['triggers']);
		assert.deepEqual(await callTool(operations, 'declassify', { source: 'caps/secret/salary', program: 'x' }), { error: 'Unknown tool "declassify".' });
		assert.deepEqual(await callTool(operations, 'ask', { question: 'May I?' }), { error: 'Unknown tool "ask".' });
	});

	test('with nothing attached, detach lists nothing', async () => {
		const { operations } = runtimeWith(['act']);
		assert.deepEqual(operations.detach(), { kind: 'listed', attached: [] });
		assert.deepEqual(await callTool(operations, 'detach', { id: 't9' }), { error: 'You have nothing attached as "t9".', attached: [] });
	});
});
