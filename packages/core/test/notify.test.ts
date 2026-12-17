import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, beforeEach, describe, test } from 'node:test';
import { Agents, Gate, HEADLESS, NOTIFY, USER, collect, deliver, grantableGroups, loadCaps, type Agent, type Approval, type Notification } from '../src/index.ts';
import { afterSending, fitted, MAX_PER_WINDOW, WINDOW_MS } from '../src/runs/notifier.ts';

// A notification goes to the user: it never asks, says who sent it, and tells
// whoever sent it nothing.

const CAPS = join(import.meta.dirname, 'fixtures', 'caps');
const HOMES = join(import.meta.dirname, '..', '..', '..', '.proto-home', `notify-test-${process.pid}`);
const caps = await loadCaps(CAPS);

let gate: Gate;
let agents: Agents;
let agent: Agent;
let prompts: Approval[];
let shown: ({ sender: string } & Notification)[];
let logged: string[];

beforeEach(() => {
	prompts = [];
	shown = [];
	logged = [];
	gate = new Gate(caps, {
		...HEADLESS,
		ask: async (approval) => (prompts.push(approval), 'once'),
		log: (who, text) => void logged.push(`${who} ${text}`),
		notify: (sender, notification) => void shown.push({ sender, ...notification }),
	});
	agents = new Agents(caps, { caps: CAPS, homes: HOMES });
	agent = agents.create('tester', ['secret']);
});
after(() => rm(HOMES, { recursive: true, force: true }));

async function program(name: string, source: string) {
	const result = await agent.programs.save(name, source);
	assert.ok(result.ok, result.ok ? '' : result.errors);
}

describe('notify', () => {
	test('an agent sends one directly, whatever its groups', async () => {
		const delivery = await deliver(gate, agent, { name: `caps/${NOTIFY}`, input: { title: 'Done' } });
		assert.deepEqual(delivery, { kind: 'done' });
		assert.deepEqual(shown, [{ sender: 'tester', title: 'Done' }]);
		assert.equal(agent.conversation.holds.sources.length, 0, 'it read nothing');
	});

	test('a program sends private data to the user without asking, and its agent learns nothing', async () => {
		agent.setPolicy({ readSensitive: 'deny' });
		await program('tell', `import notify from 'caps/a-jit/notify';
import shares from 'caps/secret/shares';
export default async () => { await notify({ key: 'shares', title: JSON.stringify(await shares()) }); };`);
		const delivery = await deliver(gate, agent, { name: 'tell' });
		assert.equal(delivery.kind, 'withheld');
		assert.equal(prompts.length, 0);
		assert.equal(shown.length, 1);
		assert.match(shown[0]!.title, /photos/);
		assert.doesNotMatch(JSON.stringify(delivery), /photos/);
	});

	test('notifying adds no question about what the agent may read already', async () => {
		agent.rules.set('secret/shares', 'read', 'allow');
		await program('tell-and-give', `import notify from 'caps/a-jit/notify';
import shares from 'caps/secret/shares';
export default async () => { await notify({ title: 'Read them' }); return shares(); };`);
		const delivery = await deliver(gate, agent, { name: 'tell-and-give' });
		assert.equal(delivery.kind, 'output');
		assert.equal(prompts.length, 0);
	});

	test('a program the user runs still notifies as the agent that wrote it', async () => {
		await program('hello', `import notify from 'caps/a-jit/notify';\nexport default async () => { await notify({ title: 'Hello' }); };`);
		await collect(gate, { who: USER, owner: agent, name: 'hello' });
		assert.deepEqual(shown, [{ sender: 'tester', title: 'Hello' }]);
	});

	test('one sent without await still arrives', async () => {
		await program('forgot', `import notify from 'caps/a-jit/notify';\nexport default async () => { notify({ title: 'Not awaited' }); return 1; };`);
		await deliver(gate, agent, { name: 'forgot' });
		assert.equal(shown.length, 1);
	});

	test('the typecheck knows its input and that it gives nothing, in a program and in a view', async () => {
		const wrongField = await agent.programs.save('wrong', `import notify from 'caps/a-jit/notify';\nexport default async () => { await notify({ text: 'x' }); };`);
		assert.match(wrongField.ok ? '' : wrongField.errors, /text/);
		const view = (title: string) => `import notify from 'caps/a-jit/notify';
export default function V(_: ViewProps) { return <button onClick={() => notify({ title: ${title} })}>tell me</button>; }`;
		const imports = { modules: [], calls: 'capabilities' } as const;
		const right = await agent.programs.checkView('caps/secret/shares', view(`'x'`), imports);
		assert.ok(right.ok, right.ok ? '' : right.errors);
		assert.equal((await agent.programs.checkView('caps/secret/shares', view('5'), imports)).ok, false);
	});
});

describe('the limit on notifications', () => {
	const flood = `import notify from 'caps/a-jit/notify';
export default async () => { for (let i = 0; i < ${MAX_PER_WINDOW + 5}; i++) await notify({ title: 'n' + i }); return 'finished'; };`;

	test('past it nothing more is shown, the user is told once, and the program cannot tell', async () => {
		await program('flood', flood);
		const first = await deliver(gate, agent, { name: 'flood' });
		const second = await deliver(gate, agent, { name: 'flood' });
		assert.deepEqual(first, { kind: 'output', output: 'finished' });
		assert.deepEqual(second, first, 'a run wholly over the limit ends the same way');
		assert.equal(shown.length, MAX_PER_WINDOW);
		assert.equal(logged.filter((line) => /tester sent more than/.test(line)).length, 1);
	});

	test('each agent has its own', async () => {
		await program('flood', flood);
		await deliver(gate, agent, { name: 'flood' });
		const other = agents.create('other', ['secret']);
		await deliver(gate, other, { name: `caps/${NOTIFY}`, input: { title: 'Mine' } });
		assert.deepEqual(shown.at(-1), { sender: 'other', title: 'Mine' });
	});

	test('a window starts over once its time has passed', () => {
		const full = { startedAt: 1_000, sent: MAX_PER_WINDOW };
		assert.equal(afterSending(full, 1_000 + WINDOW_MS - 1).sent, MAX_PER_WINDOW + 1);
		assert.deepEqual(afterSending(full, 1_000 + WINDOW_MS), { startedAt: 1_000 + WINDOW_MS, sent: 1 });
	});

	test('long text is shortened and a title is one line', () => {
		const long = fitted({ title: `two\nlines ${'x'.repeat(500)}`, body: 'y'.repeat(5_000), key: 'k' });
		assert.match(long.title, /^two lines x+…$/);
		assert.equal(long.title.length, 120);
		assert.equal(long.body!.length, 1_000);
		assert.equal(long.key, 'k');
	});
});

describe('the built-in group', () => {
	test('the typecheck knows the capabilities in it and nothing else', async () => {
		await program('any', `export default async () => 1;`);
		const stubs = await readdir(join(HOMES, 'tester', '.caps', 'a-jit'));
		assert.deepEqual(stubs.map((file) => `a-jit/${file.replace('.d.ts', '')}`), [...caps.keys()].filter((name) => name.startsWith('a-jit/')));
	});

	test('it is not one to give an agent', () => {
		assert.ok(caps.has(NOTIFY));
		assert.ok(!grantableGroups(caps).includes('a-jit'));
	});

	test('a folder with its name is not loaded, so it reaches no agent', async () => {
		const dir = await mkdtemp(join(import.meta.dirname, '.tmp-caps-'));
		try {
			await mkdir(join(dir, 'a-jit'));
			await writeFile(join(dir, 'a-jit', 'mine.ts'), `throw new Error('loaded');`);
			assert.deepEqual([...(await loadCaps(dir)).keys()], [NOTIFY]);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});
