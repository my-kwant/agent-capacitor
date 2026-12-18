import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { firstValueFrom } from 'rxjs';
import { Agents, HEADLESS, Gate, Labels, loadCaps, withoutLabels, type Agent, type Approval, type CatalogueEntry } from '@ajit/core';
import { agentOperations, type ViewCall, type ViewPort } from '@ajit/runtime';
import { converse, route, type Model, type Reply, type Surface } from '../src/index.ts';

const CAPS = join(import.meta.dirname, 'fixtures', 'caps');
const HOMES = join(import.meta.dirname, '..', '..', '..', '.proto-home', `test-agents-${process.pid}`);
let caps: Map<string, CatalogueEntry>;

before(async () => {
	caps = await loadCaps(CAPS);
});
after(() => rm(HOMES, { recursive: true, force: true }));

type Shows = Surface & ViewPort;

/** A surface that records what the user would see. */
function recording() {
	const shown: string[] = [];
	const surface: Shows = {
		say: (_who, text) => void shown.push(text),
		busy: () => { },
		ask: async () => '',
		startView: () => 'v1',
	};
	return { surface, shown };
}

/** Makes one tool call through the real agent loop and returns what the agent was given back. */
async function toolResult(gate: Gate, surface: Shows, agent: Agent, name: string, args: object) {
	let result: any;
	const model: Model = {
		async complete(_agent, messages) {
			const last = messages[messages.length - 1]!;
			if (last.role === 'tool') return (result = JSON.parse(last.content)), { content: 'done' };
			return { content: null, tool_calls: [{ id: 'c1', name, arguments: JSON.stringify(args) }] };
		},
	};
	await converse(agentOperations(gate, surface, agent), surface, model, 'go');
	return result;
}

/** The first value a view's call gives. Rejects if it failed. */
const firstOf = (signals: ReturnType<ViewCall>) => firstValueFrom(withoutLabels(signals));

describe('agent', () => {
	test('an error built from data the agent may not read reaches only the user', async () => {
		const { surface, shown } = recording();
		// The runtime tells the user how a withheld run really ended.
		const ui = { ...HEADLESS, log: (_who: string, text: string, detail?: string) => void shown.push(detail ? `${text}\n${detail}` : text) };
		const gate = new Gate(caps, ui);
		// The default policy asks before a private read. With deny, a program that imports the shares doesn't build, so it never reads them.
		const agent = new Agents(caps, { caps: CAPS, homes: HOMES }).create('tester', ['secret']);

		const saved = await agent.programs.save(
			'leak',
			`import shares from 'caps/secret/shares';
export default async () => { throw new Error('LEAK ' + JSON.stringify(await shares())); };`,
		);
		assert.ok(saved.ok, saved.ok ? '' : saved.errors);
		const result = await toolResult(gate, surface, agent, 'run_program', { name: 'leak' });
		assert.equal(result.withheld, true);
		assert.doesNotMatch(JSON.stringify(result), /LEAK/);
		assert.ok(shown.some((d) => d.includes('LEAK')), 'the user still sees the real error');
	});

	test('an error from a run that read nothing reaches the agent', async () => {
		const gate = new Gate(caps, HEADLESS);
		const agent = new Agents(caps, { caps: CAPS, homes: HOMES }).create('tester', ['secret']);
		const result = await toolResult(gate, recording().surface, agent, 'run_program', { name: 'nope' });
		assert.match(result.error, /no program/);
	});
});

describe("a view's calls", () => {
	const VIEW = `export default function V(_: ViewProps) { return <div />; }`;

	/** Shows a view over `feed` and returns the function its calls go through, with every approval the gate raised. */
	async function shownView(feed: string, groups: string[], alreadyRead?: Labels) {
		const approvals: Approval[] = [];
		const gate = new Gate(caps, { ...HEADLESS, ask: async (approval) => (approvals.push(approval), 'once') });
		const agent = new Agents(caps, { caps: CAPS, homes: HOMES }).create('viewer', groups);
		if (alreadyRead) {
			agent.conversation.receive(alreadyRead);
		}
		let call!: ViewCall;
		const surface: Shows = {
			...recording().surface,
			// The surface subscribes, as the page does: the view reads its feed.
			startView: (_who, _title, _html, values, viewCall) => (values.subscribe(), (call = viewCall), 'v1'),
		};
		const result = await toolResult(gate, surface, agent, 'show_view', { program: feed, title: 'Panel', source: VIEW });
		assert.equal(result.ok, true, JSON.stringify(result));
		return { call, approvals, agent };
	}

	test('a change asks in the name of the view, and offers no "always"', async () => {
		const { call, approvals } = await shownView('caps/act/restart', ['act']);
		approvals.length = 0;
		assert.deepEqual(await firstOf(call('caps/act/restart', undefined)), { restarted: true });
		assert.equal(approvals.length, 1);
		assert.match(approvals[0]!.text, /viewer's view "Panel" wants to: restart the box/);
		assert.deepEqual(approvals[0]!.choices.map((choice) => choice.id), ['once', 'no']);
	});

	test('a rule the user gave the agent holds for its view', async () => {
		const { call, approvals, agent } = await shownView('caps/act/restart', ['act']);
		agent.rules.set('act/restart', 'change', 'allow');
		approvals.length = 0;
		await firstOf(call('caps/act/restart', undefined));
		assert.equal(approvals.length, 0);
	});

	test('a view reaches only what its agent reaches', async () => {
		const { call } = await shownView('caps/secret/shares', ['secret']);
		await assert.rejects(firstOf(call('caps/act/restart', undefined)));
	});

	test('after showing private data, a call that leaves the network asks', async () => {
		const { call, approvals } = await shownView('caps/secret/shares', ['secret', 'out']);
		// The feed has been read by now: the view holds private data.
		await new Promise((resolve) => setTimeout(resolve, 20));
		approvals.length = 0;
		await firstOf(call('caps/out/ping', undefined));
		assert.equal(approvals.length, 1);
		assert.match(approvals[0]!.text, /leaves your network, after reading private data/);
	});

	const PRIVATE = Labels.of('secret/shares', { sensitive: true });
	const OUTSIDE = Labels.of('out/ping', { untrusted: true });

	test('a view holds the private data its agent had read when it wrote the view', async () => {
		const { call, approvals } = await shownView('caps/act/restart', ['act', 'out'], PRIVATE);
		approvals.length = 0;
		await firstOf(call('caps/out/ping', undefined));
		assert.equal(approvals.length, 1);
		assert.match(approvals[0]!.text, /view "Panel" wants to call out\/ping, which leaves your network, after reading private data/);
	});

	test('a view holds the outside text its agent had read, whatever the agent may change', async () => {
		const { call, approvals, agent } = await shownView('caps/act/restart', ['act'], OUTSIDE);
		agent.setPolicy({ mutating: 'allow' });
		approvals.length = 0;
		await firstOf(call('caps/act/restart', undefined));
		assert.equal(approvals.length, 1);
		assert.match(approvals[0]!.text, /after reading outside text/);
	});

	test('what its agent reads after showing a view is not held by the view', async () => {
		const { call, approvals, agent } = await shownView('caps/out/ping', ['out']);
		agent.conversation.receive(PRIVATE);
		approvals.length = 0;
		await firstOf(call('caps/out/ping', undefined));
		assert.equal(approvals.length, 0);
	});

	test('starting the conversation over does not clear what a view already holds', async () => {
		const { call, approvals, agent } = await shownView('caps/act/restart', ['act', 'out'], PRIVATE);
		agent.conversation.startFresh();
		approvals.length = 0;
		await firstOf(call('caps/out/ping', undefined));
		assert.equal(approvals.length, 1);
	});

	test('a view that has shown nothing private calls out without asking', async () => {
		const { call, approvals } = await shownView('caps/out/ping', ['out']);
		approvals.length = 0;
		await firstOf(call('caps/out/ping', undefined));
		assert.equal(approvals.length, 0);
	});
});

describe('router', () => {
	const registry = new Agents(new Map(), { caps: CAPS, homes: HOMES });
	const agents = ['finance', 'sysadmin'].map((name) => registry.create(name, []));
	const answering = (reply: Reply): Model => ({ complete: async () => reply });
	const call = (args: object): Reply => ({ content: null, tool_calls: [{ id: 'r', name: 'route', arguments: JSON.stringify(args) }] });

	test('matches agent names whatever their case', async () => {
		assert.deepEqual(await route(agents, answering(call({ agent: 'Finance' })), 'x', undefined), { agent: 'finance' });
	});

	test('says when the router chose none without a reason', async () => {
		const picked = await route(agents, answering(call({ agent: 'none' })), 'x', undefined);
		assert.ok('none' in picked && /said none/.test(picked.reason));
	});

	test('quotes a reply that names no agent', async () => {
		const picked = await route(agents, answering({ content: 'I think maybe nobody' }), 'x', undefined);
		assert.ok('none' in picked && /named no agent: I think maybe nobody/.test(picked.reason));
	});
});
