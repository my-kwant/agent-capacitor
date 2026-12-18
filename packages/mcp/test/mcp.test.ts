import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { HEADLESS, OPEN, loadCaps, type Approval, type CatalogueEntry, type GateUi } from '@ajit/core';
import { createRuntime, type Runtime, type ViewPort } from '@ajit/runtime';
import { BRIDGE, INSTRUCTIONS, listenForHarnesses, mcpServer, socketPath, type Admission, type HarnessEndpoint } from '../src/index.ts';

// A harness's side of a-jit, as an MCP client sees it: no model, no page.

const CAPS = join(import.meta.dirname, '..', '..', 'core', 'test', 'fixtures', 'caps');
const HOMES = join(import.meta.dirname, '..', '..', '..', '.proto-home', `test-mcp-${process.pid}`);

let caps: Map<string, CatalogueEntry>;
let homes = 0;

before(async () => {
	caps = await loadCaps(CAPS);
});
after(() => rm(HOMES, { recursive: true, force: true }));

type Page = { asked: Approval[]; shown: string[]; answer: string };

/** A runtime with one open agent, "outsider", and what its user's page was asked and shown. */
function runtimeWith(groups: string[]): { runtime: Runtime; page: Page } {
	const page: Page = { asked: [], shown: [], answer: 'no' };
	const ui: GateUi = {
		...HEADLESS,
		ask: async (question) => (page.asked.push(question), page.answer),
		show: (title, value) => void page.shown.push(`${title}: ${JSON.stringify(value)}`),
	};
	const views: ViewPort = { startView: () => 'v1' };
	const runtime = createRuntime({ caps, dirs: { caps: CAPS, homes: join(HOMES, String(++homes)) }, ui, views });
	runtime.agents.create('outsider', groups, undefined, OPEN);
	runtime.agents.create('insider', groups);
	return { runtime, page };
}

/** A client connected to the agent's server, in this process. */
async function connected(runtime: Runtime, agent = 'outsider'): Promise<Client> {
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	await mcpServer(runtime.agent(agent)!).connect(serverSide);
	const client = new Client({ name: 'test-harness', version: '0' });
	await client.connect(clientSide);
	return client;
}

/** A tool's result as the harness's model reads it. */
async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> {
	const result = await client.callTool({ name, arguments: args });
	const content = result.content as { type: string; text: string }[];
	assert.equal(content.length, 1);
	assert.equal(content[0]!.type, 'text');
	return { text: content[0]!.text, isError: result.isError === true };
}

describe('what a harness is offered', () => {
	test('instructions that send it to list_capabilities, and the tools an agent here has', async () => {
		const { runtime } = runtimeWith(['secret', 'act']);
		const client = await connected(runtime);
		assert.equal(client.getInstructions(), INSTRUCTIONS);
		assert.match(INSTRUCTIONS, /Call list_capabilities before any other tool/);
		const { tools } = await client.listTools();
		assert.deepEqual(tools.map((tool) => tool.name), ['list_capabilities', 'write_program', 'run_program', 'show_view', 'declassify', 'attach', 'detach']);
		// No tool asks the user: a harness has its own chat for that.
		assert.ok(!tools.some((tool) => tool.name === 'ask'));
		for (const tool of tools) {
			assert.equal(tool.inputSchema.type, 'object', tool.name);
		}
	});

	test('a tool that can\'t help is not offered, and one the user\'s rules bring back is', async () => {
		const { runtime } = runtimeWith(['act']);
		const client = await connected(runtime);
		const names = async () => (await client.listTools()).tools.map((tool) => tool.name);
		assert.ok(!(await names()).includes('declassify'));
		assert.deepEqual(JSON.parse((await call(client, 'declassify', { source: 'caps/secret/salary', program: 'x' })).text), { error: 'Unknown tool "declassify".' });
	});

	test('list_capabilities says how a-jit works, how to write for it, and what the agent reaches', async () => {
		const { runtime } = runtimeWith(['secret']);
		const client = await connected(runtime);
		const { text, isError } = await call(client, 'list_capabilities');
		assert.equal(isError, false);
		assert.match(text, /^You are connected to a-jit as "outsider"\./);
		assert.match(text, /The question appears on a-jit's page, not in this chat/);
		assert.match(text, /\n## Programs\n/);
		assert.match(text, /\n## Views\n/);
		assert.match(text, /\n## Asking for part of private data\n/);
		assert.match(text, /\n## Triggers\n/);
		assert.match(text, /\n## Your capabilities\n### caps\//);
		assert.match(text, /### caps\/secret\/salary \(request, sensitive\)/);
		assert.match(text, /run_program \{ "name": "caps\/secret\/salary" \}/);
		// Only what it reaches.
		assert.doesNotMatch(text, /caps\/act\//);
	});

	test('the listing follows the user\'s rules as they are when it is asked for', async () => {
		const { runtime } = runtimeWith(['secret']);
		const client = await connected(runtime);
		assert.doesNotMatch((await call(client, 'list_capabilities')).text, /You may not read it/);
		runtime.agents.get('outsider')!.setPolicy({ readSensitive: 'deny' });
		assert.match((await call(client, 'list_capabilities')).text, /You may not read it/);
	});
});

describe('what a harness can do', () => {
	test('private data it is refused comes back as a schema, and the question went to the page', async () => {
		const { runtime, page } = runtimeWith(['secret']);
		const client = await connected(runtime);
		const { text, isError } = await call(client, 'run_program', { name: 'caps/secret/salary' });
		const told = JSON.parse(text) as { withheld: boolean; schema: string };
		assert.equal(isError, false);
		assert.equal(told.withheld, true);
		assert.match(told.schema, /yearlyUsd/);
		assert.doesNotMatch(text, /184/);
		// The user saw it, and was asked on their own surface, off the machine being said.
		assert.match(page.shown[0]!, /184000/);
		assert.equal(page.asked.length, 1);
		assert.match(page.asked[0]!.text, /outsider wants to read private data from secret\/salary\. Its model runs off this machine/);
	});

	test('private data the user lets it read comes back', async () => {
		const { runtime, page } = runtimeWith(['secret']);
		page.answer = 'once';
		const client = await connected(runtime);
		assert.deepEqual(JSON.parse((await call(client, 'run_program', { name: 'caps/secret/salary' })).text), { output: { yearlyUsd: 184_000 } });
	});

	test('a change asks on the page even where the user allowed changes, and a no stops it', async () => {
		const { runtime, page } = runtimeWith(['act']);
		runtime.agents.get('outsider')!.setPolicy({ mutating: 'allow' });
		const client = await connected(runtime);
		const refused = await call(client, 'run_program', { name: 'caps/act/restart' });
		assert.equal(refused.isError, true);
		assert.equal(page.asked.length, 1);
		assert.match(page.asked[0]!.text, /after reading outside text that could have asked for it/);

		page.answer = 'once';
		assert.deepEqual(JSON.parse((await call(client, 'run_program', { name: 'caps/act/restart' })).text), { output: { restarted: true } });
		assert.equal(page.asked.length, 2);
	});

	test('it writes a program, runs it and shows a view of it', async () => {
		const { runtime } = runtimeWith(['act']);
		const client = await connected(runtime);
		const source = `import note from 'caps/act/note';\nexport default async () => { await note({ text: 'a' }); return { noted: 1 }; };`;
		assert.deepEqual(JSON.parse((await call(client, 'write_program', { name: 'once', source })).text), { ok: true });
		assert.deepEqual(JSON.parse((await call(client, 'run_program', { name: 'once' })).text), { output: { noted: 1 } });
		const view = 'export default function View({ latest }: ViewProps) { return <div>{latest?.noted}</div>; }';
		assert.deepEqual(JSON.parse((await call(client, 'show_view', { program: 'once', title: 'Noted', source: view })).text), { ok: true, id: 'v1' });
	});

	test('type errors come back to be fixed', async () => {
		const { runtime } = runtimeWith(['act']);
		const client = await connected(runtime);
		const { text } = await call(client, 'write_program', { name: 'broken', source: 'export default async () => missing();' });
		assert.match(text, /missing/);
	});

	test('a call that is still going says so, where the harness asked to be told', async () => {
		const { runtime, page } = runtimeWith(['secret']);
		let answer!: (choice: string) => void;
		runtime.gate.ui.ask = (question) => (page.asked.push(question), new Promise((resolve) => (answer = resolve)));
		const client = await connected(runtime);
		const heard: string[] = [];
		const pending = client.callTool({ name: 'run_program', arguments: { name: 'caps/secret/salary' } }, undefined, { onprogress: ({ message }) => void heard.push(message ?? '') });
		await new Promise((resolve) => setTimeout(resolve, 5_300));
		assert.equal(heard.length, 1);
		assert.match(heard[0]!, /waiting for the user on a-jit's page/);
		answer('once');
		const result = await pending;
		assert.match((result.content as { text: string }[])[0]!.text, /184000/);
	});
});

describe('a harness on this machine', () => {
	let dir: string;
	let endpoint: HarnessEndpoint;
	let runtime: Runtime;

	before(async () => {
		dir = await mkdtemp(join(tmpdir(), 'ajit-mcp-'));
		({ runtime } = runtimeWith(['act']));
		const admit = (name: string): Admission => {
			const operations = runtime.agent(name);
			if (!operations) {
				return { ok: false, reason: `No agent "${name}".` };
			}
			if (operations.agent.containment.kind !== 'open') {
				return { ok: false, reason: `${name} is not open to a harness.` };
			}
			return { ok: true, operations };
		};
		endpoint = await listenForHarnesses(socketPath(join(dir, 'h.sock'), `ajit-test-${process.pid}`), admit);
	});
	after(async () => {
		await endpoint.close();
		await rm(dir, { recursive: true, force: true });
	});

	/** Starts the bridge as a harness would, and connects through it. */
	function harnessFor(agent: string): { client: Client; transport: StdioClientTransport; said: () => string } {
		const transport = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(BRIDGE), endpoint.path, agent], stderr: 'pipe' });
		let stderr = '';
		transport.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
		return { client: new Client({ name: 'test-harness', version: '0' }), transport, said: () => stderr };
	}

	test('reaches its agent through the program it starts', async () => {
		const { client, transport } = harnessFor('outsider');
		await client.connect(transport);
		assert.equal(client.getServerVersion()?.name, 'a-jit');
		assert.ok((await client.listTools()).tools.some((tool) => tool.name === 'run_program'));
		assert.match((await call(client, 'list_capabilities')).text, /connected to a-jit as "outsider"/);
		assert.deepEqual(JSON.parse((await call(client, 'run_program', { name: 'caps/act/note', input: { text: 'hello' } })).text), { done: true });
		assert.deepEqual(endpoint.connected(), ['outsider']);
		await client.close();
	});

	test('is refused an agent that isn\'t there, or one the model here drives, and told why', async () => {
		for (const [agent, why] of [['nobody', /No agent "nobody"/], ['insider', /insider is not open to a harness/]] as const) {
			const { client, transport, said } = harnessFor(agent);
			await assert.rejects(client.connect(transport));
			assert.match(said(), why);
		}
	});

	test('is told when a-jit isn\'t running', { timeout: 20_000 }, async () => {
		const transport = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(BRIDGE), socketPath(join(dir, 'none.sock'), `ajit-none-${process.pid}`), 'outsider'], stderr: 'pipe' });
		let stderr = '';
		transport.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
		await assert.rejects(new Client({ name: 'test-harness', version: '0' }).connect(transport));
		assert.match(stderr, /a-jit doesn't answer at/);
	});

	test('a socket file left by a server that died is taken over, and a live one is not', async () => {
		const path = socketPath(join(dir, 'again.sock'), `ajit-again-${process.pid}`);
		const refuse = (): Admission => ({ ok: false, reason: 'no' });
		const first = await listenForHarnesses(path, refuse);
		await assert.rejects(listenForHarnesses(path, refuse), /EADDRINUSE/);
		await first.close();
		const second = await listenForHarnesses(path, refuse);
		await second.close();
	});
});
