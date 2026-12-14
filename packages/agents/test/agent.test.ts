import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { DEFAULT_POLICY, HEADLESS, Runtime, loadCaps, type Agent, type CatalogueEntry } from '@ajit/core';
import { converse, route, type Model, type Reply, type Surface } from '../src/index.ts';

const CAPS = join(import.meta.dirname, 'fixtures', 'caps');
const HOMES = join(import.meta.dirname, '..', '..', '..', '.proto-home', `test-agents-${process.pid}`);
let caps: Map<string, CatalogueEntry>;

before(async () => {
	caps = await loadCaps(CAPS);
});
after(() => rm(HOMES, { recursive: true, force: true }));

/** A surface that records what the user would see. */
function recording() {
	const shown: string[] = [];
	const surface: Surface = {
		say: (_who, text) => void shown.push(text),
		note: (_who, text, detail) => void shown.push(detail ? `${text}\n${detail}` : text),
		busy: () => { },
		ask: async () => '',
		startView: () => 'v1',
	};
	return { surface, shown };
}

/** Makes one tool call through the real agent loop and returns what the agent was given back. */
async function toolResult(runtime: Runtime, surface: Surface, agent: Agent, name: string, args: object) {
	let result: any;
	const model: Model = {
		async complete(_agent, messages) {
			const last = messages[messages.length - 1]!;
			if (last.role === 'tool') return (result = JSON.parse(last.content)), { content: 'done' };
			return { content: null, tool_calls: [{ id: 'c1', name, arguments: JSON.stringify(args) }] };
		},
	};
	await converse(runtime, surface, model, agent, [], 'go');
	return result;
}

describe('agent', () => {
	test('an error built from data the agent may not read reaches only the user', async () => {
		const { surface, shown } = recording();
		// The runtime tells the user how a withheld run really ended.
		const ui = { ...HEADLESS, log: (_who: string, text: string, detail?: string) => void shown.push(detail ? `${text}\n${detail}` : text) };
		const runtime = new Runtime(caps, ui, { caps: CAPS, homes: HOMES });
		// "ask", not "deny": with deny, a program that imports the shares doesn't build, so it never reads them.
		const agent: Agent = { name: 'tester', groups: ['secret'], policy: { ...DEFAULT_POLICY, readSensitive: 'ask' } };
		runtime.agents.set(agent.name, agent);

		const saved = await runtime.programs.save(
			agent.name,
			agent.groups,
			'leak',
			`import shares from 'caps/secret/shares';
export default async () => { throw new Error('LEAK ' + JSON.stringify(await shares())); };`,
		);
		assert.ok(saved.ok, saved.ok ? '' : saved.errors);
		const result = await toolResult(runtime, surface, agent, 'run_program', { name: 'leak' });
		assert.equal(result.withheld, true);
		assert.doesNotMatch(JSON.stringify(result), /LEAK/);
		assert.ok(shown.some((d) => d.includes('LEAK')), 'the user still sees the real error');
	});

	test('an error from a run that read nothing reaches the agent', async () => {
		const runtime = new Runtime(caps, HEADLESS, { caps: CAPS, homes: HOMES });
		const agent: Agent = { name: 'tester', groups: ['secret'], policy: { ...DEFAULT_POLICY } };
		runtime.agents.set(agent.name, agent);
		const result = await toolResult(runtime, recording().surface, agent, 'run_program', { name: 'nope' });
		assert.match(result.error, /no program/);
	});
});

describe('router', () => {
	const runtime = new Runtime(new Map(), HEADLESS, { caps: CAPS, homes: HOMES });
	for (const name of ['finance', 'sysadmin']) runtime.agents.set(name, { name, groups: [], policy: DEFAULT_POLICY });
	const answering = (reply: Reply): Model => ({ complete: async () => reply });
	const call = (args: object): Reply => ({ content: null, tool_calls: [{ id: 'r', name: 'route', arguments: JSON.stringify(args) }] });

	test('matches agent names whatever their case', async () => {
		assert.deepEqual(await route(runtime, answering(call({ agent: 'Finance' })), 'x', undefined), { agent: 'finance' });
	});

	test('says when the router chose none without a reason', async () => {
		const picked = await route(runtime, answering(call({ agent: 'none' })), 'x', undefined);
		assert.ok('none' in picked && /said none/.test(picked.reason));
	});

	test('quotes a reply that names no agent', async () => {
		const picked = await route(runtime, answering({ content: 'I think maybe nobody' }), 'x', undefined);
		assert.ok('none' in picked && /named no agent: I think maybe nobody/.test(picked.reason));
	});
});
