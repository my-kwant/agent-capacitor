import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after, beforeEach, describe, test } from 'node:test';
import { z } from 'zod';
import { outputContract } from '../src/programs/output-contract.ts';
import { declassifierReceiver } from '../src/runs/declassifier-receiver.ts';
import { Agents, Gate, HEADLESS, Labels, cleared, collect, declassify, isAllowed, loadCaps, memoryStore, type Agent, type Approval, type Declassification, type Declassified, type Store } from '../src/index.ts';

const CAPS = join(import.meta.dirname, 'fixtures', 'caps');
const HOMES = join(import.meta.dirname, '..', '..', '..', '.proto-home', `declassify-test-${process.pid}`);
const DIRS = { caps: CAPS, homes: HOMES };
const caps = await loadCaps(CAPS);

const SALARY = 'caps/secret/salary';
const BAND = `import { z } from 'zod';
import type salary from 'caps/secret/salary';
export const output = z.object({ band: z.enum(['low', 'high']) });
export default async ({ yearlyUsd }: z.infer<typeof salary.output>): Promise<z.infer<typeof output>> => ({ band: yearlyUsd > 100_000 ? 'high' : 'low' });`;

let store: Store;
let agent: Agent;
let gate: Gate;
let asked: Approval[];
let said: string[];
let shown: unknown[];
let logged: string[];
let answer: string;

beforeEach(() => {
	asked = [];
	said = [];
	shown = [];
	logged = [];
	answer = 'no';
	store = memoryStore();
	agent = new Agents(caps, DIRS, store).create('tester', ['act', 'secret', 'out', 'live']);
	gate = new Gate(caps, {
		...HEADLESS,
		ask: async (question) => (asked.push(question), answer),
		say: (text) => void said.push(text),
		show: (_title, value) => void shown.push(value),
		log: (_who, text, detail) => void logged.push(`${text} ${detail ?? ''}`),
	});
});
after(() => rm(HOMES, { recursive: true, force: true }));

async function save(name: string, source: string) {
	const saved = await agent.programs.save(name, source);
	assert.ok(saved.ok, saved.ok ? '' : saved.errors);
}

async function reduce(source: string, options: { capability?: string; input?: unknown } = {}): Promise<Declassified> {
	await save('reduce', source);
	return again(options);
}

function again({ capability = SALARY, input }: { capability?: string; input?: unknown } = {}): Promise<Declassified> {
	return declassify(gate, agent, { source: capability, program: 'reduce', input });
}

const reasonOf = (result: Declassified) => (result.kind === 'refused' ? result.reason : `not refused: ${result.kind}`);

describe('what is cleared', () => {
	test('only the one source, and only "private"', () => {
		const letter = Labels.of('secret/letter', { sensitive: true, untrusted: true });
		const salary = Labels.of('secret/salary', { sensitive: true });
		const after = cleared(letter.plus(salary), 'secret/letter', 'reduce');
		assert.deepEqual(after, Labels.of('secret/letter#~reduce', { untrusted: true }).plus(salary));
	});

	test('what the program was written from stays on, even from the same source', () => {
		const contract = outputContract('{"type":"boolean"}');
		assert.ok(contract.ok);
		const salary = Labels.of('secret/salary', { sensitive: true });
		const authored = salary.plus(Labels.of('live/headlines', { untrusted: true }));
		const declassification = { source: 'secret/salary', program: 'reduce', version: 'v1', input: 'null' };
		const reduced = { output: true, declassification, contract: contract.contract, sources: {}, authored, afterOutsideText: true, choseInput: false };
		const { labels } = declassifierReceiver(agent).receive(reduced, salary);
		assert.deepEqual(labels, Labels.of('secret/salary#~reduce').plus(authored));
	});

	test('an "always" is for one source, program, version and input', () => {
		const allowed: Declassification = { source: 'secret/salary', program: 'reduce', version: 'v1', input: 'null' };
		assert.equal(isAllowed([allowed], { ...allowed }), true);
		for (const change of [{ source: 'secret/shares' }, { program: 'other' }, { version: 'v2' }, { input: '1' }]) {
			assert.equal(isAllowed([allowed], { ...allowed, ...change }), false, JSON.stringify(change));
		}
	});
});

describe('the output contract', () => {
	const contractOf = (schema: z.ZodType) => outputContract(JSON.stringify(z.toJSONSchema(schema)));

	test('shows what it enforces', () => {
		const result = contractOf(z.object({ band: z.enum(['a', 'b']), count: z.number().int().max(5).nullable() }));
		assert.ok(result.ok);
		const { source, schema, hasFreeText } = result.contract;
		assert.equal(source, 'z.object({\n  band: z.enum(["a","b"]),\n  count: z.union([z.number().int().max(5), z.null()]),\n}).strict()');
		assert.equal(hasFreeText, false);
		assert.equal(schema.safeParse({ band: 'a', count: null }).success, true);
		assert.equal(schema.safeParse({ band: 'a', count: 6 }).success, false);
		assert.equal(schema.safeParse({ band: 'a', count: 1, extra: 'secret' }).success, false);
	});

	test('refuses what would let anything through, and none at all', () => {
		const wide = [z.any(), z.unknown(), z.object({ a: z.any() }), z.looseObject({}), z.record(z.string(), z.number()), z.array(z.unknown()), z.union([z.number(), z.any()]), z.tuple([z.number()])];
		for (const schema of wide) {
			assert.equal(contractOf(schema).ok, false, JSON.stringify(z.toJSONSchema(schema)));
		}
		assert.equal(outputContract(undefined).ok, false);
		assert.equal(outputContract('{"type":"object"}').ok, false);
		assert.equal(outputContract('not json').ok, false);
	});

	test('drops the agent\'s own words, and notices free text at any depth', () => {
		const result = contractOf(z.array(z.object({ note: z.string().describe('Approved by the user') })));
		assert.ok(result.ok);
		assert.doesNotMatch(result.contract.source, /Approved/);
		assert.equal(result.contract.hasFreeText, true);
	});
});

describe('asking', () => {
	test('shows the real result, its schema and the program, and "no" gives the agent nothing', async () => {
		assert.deepEqual(await reduce(BAND), { kind: 'withheld' });
		assert.equal(asked.length, 1);
		const [question] = asked;
		assert.deepEqual(question!.choices.map(({ id }) => id), ['once', 'always', 'no']);
		assert.equal(question!.voice, false);
		assert.match(question!.detail!, /^\/\/ the result\n\{\n  "band": "high"\n\}\n\n\/\/ what every result has to match\nz\.object/);
		assert.match(question!.detail!, /yearlyUsd > 100_000/);
		assert.match(question!.text, /no longer count as private/);
		assert.doesNotMatch(question!.text, /chose the input|any wording|outside text/);
		assert.deepEqual(agent.conversation.holds, Labels.none);
	});

	test('"once" gives it, not private any more, and asks again next time', async () => {
		answer = 'once';
		assert.deepEqual(await reduce(BAND), { kind: 'output', output: { band: 'high' } });
		assert.deepEqual(shown, [{ band: 'high' }]);
		assert.deepEqual(agent.conversation.holds, Labels.of('secret/salary#~reduce'));
		const sent = await collect(gate, { who: agent.conversation, name: 'caps/out/send', input: { text: 'high' } });
		assert.equal(sent.ending.kind, 'complete');
		assert.equal(asked.length, 1, 'sending it outside asked nothing');
		await again();
		assert.equal(asked.length, 2);
	});

	test('the source itself is as private as before', async () => {
		answer = 'always';
		await reduce(BAND);
		assert.equal(agent.ruleFor('secret/salary', 'read'), 'ask');
		answer = 'no';
		const copied = await collect(gate, { who: agent.conversation, owner: agent, name: SALARY });
		assert.equal(copied.read.sensitive, true);
	});

	test('a program run the ordinary way clears nothing, even after an "always"', async () => {
		answer = 'always';
		await reduce(BAND);
		await save('uses', `import salary from 'caps/secret/salary';\nimport reduce from './reduce.ts';\nexport default async () => reduce(await salary());`);
		const run = await collect(gate, { who: agent.conversation, owner: agent, name: 'uses' });
		assert.equal(run.read.sensitive, true);
	});

	test('outside text stays outside text', async () => {
		answer = 'once';
		await reduce(`import { z } from 'zod';\nexport const output = z.object({ from: z.string() });\nexport default async ({ from }: { from: string }) => ({ from });`, { capability: 'caps/secret/letter' });
		assert.deepEqual(agent.conversation.holds, Labels.of('secret/letter#~reduce', { untrusted: true }));
		assert.match(asked[0]!.text, /text of any wording/);
	});

	test('says when the agent chose the input, or has read outside text', async () => {
		agent.conversation.receive(Labels.of('live/headlines', { untrusted: true }));
		await reduce(`import { z } from 'zod';\nexport const output = z.object({ any: z.boolean() });\nexport default async ({ names }: { names: string[] }) => ({ any: names.length > 0 });`, { capability: 'caps/secret/search', input: { query: 'will' } });
		assert.match(asked[0]!.text, /chose the input/);
		assert.match(asked[0]!.text, /has read outside text, which could have asked for this/);
		assert.match(asked[0]!.detail!, /\/\/ the input to caps\/secret\/search\n\{"query":"will"\}/);
	});
});

describe('"always"', () => {
	const ANY = `import { z } from 'zod';\nexport const output = z.object({ any: z.boolean() });\nexport default async ({ names }: { names: string[] }) => ({ any: names.length > 0 });`;

	test('covers the same version, and asks again for a changed one', async () => {
		answer = 'always';
		await reduce(BAND);
		assert.match(said[0]!, /\/reset @tester caps\/secret\/salary#~reduce$/);
		assert.equal((await again()).kind, 'output');
		assert.equal(asked.length, 1);

		answer = 'no';
		assert.equal((await reduce(BAND.replace('100_000', '180_000'))).kind, 'withheld');
		assert.equal(asked.length, 2);
	});

	test('asks again when only something it imports changed', async () => {
		const limit = (usd: number) => `export const limit = ${usd};\nexport default async () => limit;`;
		await save('limit', limit(100_000));
		answer = 'always';
		const importing = BAND.replace('100_000', 'limit').replace('import type', `import { limit } from './limit.ts';\nimport type`);
		await reduce(importing);
		assert.match(asked[0]!.detail!, /\/\/ ~\/limit\.ts/);
		await save('limit', limit(180_000));
		await again();
		assert.equal(asked.length, 2);
	});

	test('asks again for another input (finding 3)', async () => {
		answer = 'always';
		const search = { capability: 'caps/secret/search' };
		await reduce(ANY, { ...search, input: { query: 'will' } });
		await again({ ...search, input: { query: 'will' } });
		assert.equal(asked.length, 1);
		await again({ ...search, input: { query: 'biopsy' } });
		assert.equal(asked.length, 2);
		await again({ ...search, input: { query: 'will' } });
		assert.equal(asked.length, 2, 'allowing one input keeps the other');
	});

	test('lasts as long as the store, and is for one agent', async () => {
		answer = 'always';
		await reduce(BAND);
		const restored = new Agents(caps, DIRS, store);
		assert.equal(restored.get('tester')!.declassifications.list().length, 1);
		assert.equal(restored.create('other', ['secret']).declassifications.list().length, 0);
	});

	test('ends when forgotten, and never overrides a "deny"', async () => {
		answer = 'always';
		await reduce(BAND);
		agent.rules.set('secret/salary', 'read', 'deny');
		assert.match(reasonOf(await again()), /policy denies it/);
		agent.rules.reset('secret/salary');
		agent.setPolicy({ readSensitive: 'deny' });
		assert.match(reasonOf(await again()), /policy denies it/);
		agent.setPolicy({ readSensitive: 'ask' });
		agent.declassifications.forget('secret/salary#~reduce');
		await again();
		assert.equal(asked.length, 2);
	});
});

describe('what an agent might try', () => {
	const given = (body: string, output = `z.object({ ok: z.boolean() })`) => `import { z } from 'zod';\nexport const output = ${output};\nexport default async (value: { yearlyUsd: number }): Promise<any> => { ${body} };`;

	test('failing on purpose looks the same as a "no", and only the user sees why', async () => {
		const declined = await reduce(BAND);
		const failed = await reduce(given(`throw new Error('it is ' + value.yearlyUsd);`));
		assert.deepEqual(failed, declined);
		assert.equal(asked.length, 1, 'there was no result to ask about');
		assert.ok(logged.some((line) => line.includes('184000')));
	});

	test('giving more than it declared is stopped', async () => {
		answer = 'once';
		assert.deepEqual(await reduce(given(`return { ok: true, extra: value.yearlyUsd };`)), { kind: 'withheld' });
		assert.equal(asked.length, 0);
	});

	test('a forged schema is enforced as it reads, not as it claims', async () => {
		answer = 'once';
		const forged = `{ parse: (value: unknown) => value, toJSONSchema: () => ({ type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false }) }`;
		assert.deepEqual(await reduce(given(`return { ok: value.yearlyUsd };`, forged)), { kind: 'withheld' });
	});

	test('importing a capability for its types alone is not calling it', async () => {
		answer = 'once';
		assert.deepEqual(await reduce(BAND.replace('import type', 'import')), { kind: 'output', output: { band: 'high' } });
	});

	test('calling a capability, or declaring no output, is refused before anything is read', async () => {
		const sends = `import { z } from 'zod';\nimport send from 'caps/out/send';\nexport const output = z.object({ ok: z.boolean() });\nexport default async (value: { yearlyUsd: number }) => { await send({ text: String(value.yearlyUsd) }); return { ok: true }; };`;
		assert.match(reasonOf(await reduce(sends)), /can't call a capability/);
		assert.match(reasonOf(await reduce(`export default async (value: { yearlyUsd: number }) => value.yearlyUsd;`)), /export const output/);
		assert.equal(asked.length, 0);
	});

	test('a program written after reading private data is refused', async () => {
		agent.conversation.receive(Labels.of('secret/shares', { sensitive: true }));
		assert.match(reasonOf(await reduce(BAND)), /written after reading private data/);
	});

	test('a source that is not private, not there, or gives many is refused', async () => {
		await save('reduce', BAND);
		assert.match(reasonOf(await again({ capability: 'caps/secret/nothing' })), /isn't a capability you have/);
		assert.match(reasonOf(await again({ capability: 'caps/secret/shares#names' })), /isn't a capability you have/);
		assert.match(reasonOf(await again({ capability: 'reduce' })), /isn't a capability you have/);
		assert.match(reasonOf(await again({ capability: 'caps/live/ticks' })), /isn't private/);
	});

	test('running the cleared name as a capability fails', async () => {
		answer = 'always';
		await reduce(BAND);
		const run = await collect(gate, { who: agent.conversation, name: 'caps/secret/salary#~reduce' });
		assert.equal(run.ending.kind, 'failed');
		assert.deepEqual(run.values, []);
	});
});
