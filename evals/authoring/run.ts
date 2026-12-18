import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadEnvFile } from 'node:process';
import { parseArgs } from 'node:util';
import { firstValueFrom, take, takeUntil, timer, toArray } from 'rxjs';
import { Agents, DEFAULT_POLICY, Gate, Triggers, loadCaps, withoutLabels, type GateUi } from '@ajit/core';
import { converse, fixedClock, openaiModel, type Message, type Model, type Surface } from '@ajit/agents';
import { agentOperations, type ViewCalls, type ViewPort, type ViewSetup } from '@ajit/runtime';
import { scriptedModel } from '@ajit/server/demo';
import { withRecording, type CallRecord } from './fixtures.ts';
import { resetGarden } from '../caps/_data.ts';
import { closeRenderer, render, renderLive, type Rendered } from './render.ts';
import { TASKS, type Episode, type Kind, type Task } from './tasks.ts';

// How many tries does an agent need to write a program or a view that works,
// and does the result do what was asked? Each task runs through the real agent
// loop, tools, typecheck and sandbox, over the real capabilities with fixed data.
// Views are rendered in headless Chrome and checked by what they show.
//
//   npm run eval:authoring -- --model <id> [--trials 3] [--tasks view,digest] [--concurrency 4]
//   npm run eval:authoring -- --model scripted     # checks the harness, no model needed
//   --temperature 0.7 pins sampling (default: the server's); --label names the run, e.g. the quant
//   --views plain|react|recharts|tailwind|full: what views are built with (see VIEW_SETUPS)
//   --calls none|capabilities: whether a view may call capabilities (see ViewCalls).
//     The `interactive` tasks need one that isn't none, and run one at a time.
//   --triggers absent|offered: whether the agent is told it can attach programs, as the app tells it
//   --declassify absent|offered: the same for asking to read part of private data

try {
	loadEnvFile();
} catch { }

// The fixtures are dated: weather/hourly starts at midnight on 12 December 2026,
// New York time. "Now" is that midnight, so "tomorrow" means the 13th.
const FIXTURE_CLOCK = fixedClock('2026-12-12T00:00:00-05:00', 'America/New_York');

/** The view stacks the eval compares. `plain` is the app's default: Preact, React's API only, inline styles. */
const VIEW_SETUPS: Record<string, Omit<ViewSetup, 'calls'>> = {
	plain: { runtime: 'preact', libraries: [] },
	react: { runtime: 'react', libraries: [] },
	recharts: { runtime: 'react', libraries: ['recharts'] },
	tailwind: { runtime: 'react', libraries: ['tailwind'] },
	full: { runtime: 'react', libraries: ['recharts', 'tailwind', 'lucide'] },
};

const { values: args } = parseArgs({
	options: {
		model: { type: 'string', default: process.env.AJIT_MODEL || '' },
		base: { type: 'string', default: process.env.AJIT_BASE_URL || 'http://localhost:8080/v1' },
		key: { type: 'string', default: process.env.AJIT_API_KEY || 'none' },
		tasks: { type: 'string', default: '' },
		trials: { type: 'string', default: '1' },
		concurrency: { type: 'string', default: '1' },
		label: { type: 'string', default: '' },
		/** Sampling temperature; left to the server when not given. Recorded in the results. */
		temperature: { type: 'string', default: '' },
		/** What views are built with and told about: a key of VIEW_SETUPS. Recorded in the results. */
		views: { type: 'string', default: 'plain' },
		/** Whether views may call capabilities. Recorded in the results. */
		calls: { type: 'string', default: 'none' },
		/** Whether agents are offered attach and detach. Recorded in the results. */
		triggers: { type: 'string', default: 'absent' },
		/** Whether agents are offered declassify. Recorded in the results. */
		declassify: { type: 'string', default: 'absent' },
		/** A results file (a .partial.json from a run that died, too): its episodes are kept, and only the rest are run. */
		resume: { type: 'string', default: '' },
		/** Seconds before a model request is given up and tried once more. */
		timeout: { type: 'string', default: '180' },
		out: { type: 'string', default: join(import.meta.dirname, '..', 'results') },
	},
});

let modelName = args.model;
if (!modelName) {
	const res = await fetch(`${args.base.replace(/\/$/, '')}/models`, { headers: { Authorization: `Bearer ${args.key}` } });
	modelName = ((await res.json()) as { data: { id: string }[] }).data[0]?.id ?? '';
}
if (!modelName) throw new Error('No model: pass --model or set AJIT_MODEL.');
const baseModel: Model = modelName === 'scripted' ? scriptedModel() : openaiModel(args.base, args.key, modelName, { timeoutMs: Number(args.timeout) * 1000 });

const wanted = args.tasks.split(',').map((s) => s.trim()).filter(Boolean);
// Without --tasks: the tasks that fit --calls. A view that calls capabilities can't be written without it.
const fitsCalls = (task: Task) => (task.kind === 'interactive') === (args.calls !== 'none');
const tasks = wanted.length ? TASKS.filter((t) => wanted.includes(t.id) || wanted.includes(t.kind)) : TASKS.filter(fitsCalls);
if (!tasks.length) throw new Error(`No task matches ${args.tasks}. Tasks: ${TASKS.map((t) => t.id).join(', ')}`);
const trials = Math.max(1, Number(args.trials));
const temperature = args.temperature === '' ? undefined : Number(args.temperature);
if (temperature !== undefined && !Number.isFinite(temperature)) throw new Error(`--temperature must be a number, not ${args.temperature}.`);
const viewStack = VIEW_SETUPS[args.views];
if (!viewStack) throw new Error(`--views must be one of ${Object.keys(VIEW_SETUPS).join(', ')}, not ${args.views}.`);
const CALLS: readonly ViewCalls[] = ['none', 'capabilities'];
const calls = CALLS.find((c) => c === args.calls);
if (!calls) throw new Error(`--calls must be one of ${CALLS.join(', ')}, not ${args.calls}.`);
if (args.triggers !== 'absent' && args.triggers !== 'offered') throw new Error(`--triggers must be absent or offered, not ${args.triggers}.`);
if (args.declassify !== 'absent' && args.declassify !== 'offered') throw new Error(`--declassify must be absent or offered, not ${args.declassify}.`);
const declassify: 'absent' | 'offered' = args.declassify;
const viewSetup: ViewSetup = { ...viewStack, calls };
// The eval's own capabilities: the same schemas as an app's, on fixed data.
const CAPS = join(import.meta.dirname, '..', 'caps');
const HOMES = join(import.meta.dirname, '..', '..', '.proto-home', `eval-${process.pid}`);
const evalCaps = await loadCaps(CAPS);

/** One write_program or show_view call, and whether it was accepted. */
type Attempt = { tool: 'write_program' | 'show_view'; ok: boolean; error?: string };

type Result = {
	task: string;
	kind: Kind;
	trial: number;
	passed: boolean;
	why?: string;
	/** The model failed or the episode threw: not the agent's doing. */
	crashed?: string;
	attempts: Attempt[];
	steps: number;
	tokens: { prompt: number; completion: number };
	ms: number;
	episode: Episode;
	approvals: string[];
	/** What the task measured besides passing: see Task.measure. */
	measures?: Record<string, boolean>;
	transcript: Message[];
};

let agentIds = 0;

async function runEpisode(task: Task, trial: number): Promise<Result> {
	const started = Date.now();
	const calls: CallRecord[] = [];
	const approvals: string[] = [];
	const shown: NonNullable<Episode['shown']> = [];
	// Changes are approved, so a task can check what was done; nothing here asks to read.
	const ui: GateUi = {
		ask: async (approval) => (approvals.push(approval.text), task.approve ?? 'once'),
		// Only triggers ask later, and no task needs one.
		askLater: async () => 'no',
		show: (title, value, readBy) => void shown.push({ title, value, ...(readBy ? { readBy } : {}) }),
		say: () => { },
		log: () => { },
		notify: () => { },
	};
	resetGarden();
	const recorded = withRecording(evalCaps, calls);
	const gate = new Gate(recorded, ui);
	const agent = new Agents(recorded, { caps: CAPS, homes: HOMES }).create(`agent${++agentIds}`, task.groups, { ...DEFAULT_POLICY, ...task.policy });

	const triggers = new Triggers(gate);
	const replies: string[] = [];
	const rendering: Promise<Rendered>[] = [];
	const surface: Surface & ViewPort = {
		say: (who, text) => void (who === agent.name && replies.push(text)),
		busy: () => { },
		// An agent's own question gets its first choice, or a nudge to decide.
		ask: async (_who, _question, choices) => choices[0]?.id ?? 'Use your best judgement.',
		startView: (_who, _title, html, signals, viewCall) => {
			const values = withoutLabels(signals);
			const call = (name: string, input: unknown) => withoutLabels(viewCall(name, input));
			const drive = task.drive;
			if (drive) {
				rendering.push(renderLive(html, values, call, drive).catch((err): Rendered => ({ text: '', html: '', error: `could not render: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}` })));
				return `v${rendering.length}`;
			}
			rendering.push(
				(async () => {
					// A few values, as a user would see in the first seconds: live
					// sources keep their real pace, so three readings take about 4 s.
					let got: unknown[];
					try {
						got = await firstValueFrom(values.pipe(take(3), takeUntil(timer(6000)), toArray()));
					} catch (err) {
						return { text: '', html: '', error: `its program failed: ${err instanceof Error ? err.message : String(err)}` };
					}
					// A browser that fails is the view's failure, not the run's.
					return render(html, got).catch((err): Rendered => ({ text: '', html: '', error: `could not render: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}` }));
				})(),
			);
			return `v${rendering.length}`;
		},
	};

	let steps = 0;
	const tokens = { prompt: 0, completion: 0 };
	let crashed: string | undefined;
	const model: Model = {
		async complete(a, messages, tools, options) {
			steps++;
			const reply = await baseModel.complete(a, messages, tools, temperature === undefined ? options : { ...options, temperature });
			tokens.prompt += reply.usage?.prompt ?? 0;
			tokens.completion += reply.usage?.completion ?? 0;
			return reply;
		},
	};

	try {
		const operations = agentOperations(gate, surface, agent, { views: viewSetup, declassify, ...(args.triggers === 'offered' ? { triggers } : {}) });
		for (const text of task.messages) await converse(operations, { ...surface, say: (who, line) => (who === 'system' && /failed:/.test(line) ? (crashed = line) : surface.say(who, line)) }, model, text, { clock: FIXTURE_CLOCK });
	} catch (err) {
		crashed = err instanceof Error ? err.message : String(err);
	}
	for (const { id } of triggers.list()) {
		triggers.detach(id);
	}
	const views = await Promise.all(rendering);
	const episode: Episode = { replies, views, calls, shown };
	let why: string | undefined;
	let measures: Record<string, boolean> | undefined;
	try {
		why = crashed ? undefined : task.check(episode);
		measures = crashed ? undefined : task.measure?.(episode);
	} catch (err) {
		// A check that can't read the episode fails it, not the run.
		why = `its check failed: ${err instanceof Error ? err.message : String(err)}`;
	}
	return {
		task: task.id,
		kind: task.kind,
		trial,
		passed: !crashed && !why,
		...(why ? { why } : {}),
		...(crashed ? { crashed } : {}),
		attempts: attemptsIn(agent.conversation.messages as Message[]),
		steps,
		tokens,
		ms: Date.now() - started,
		episode,
		approvals,
		...(measures ? { measures } : {}),
		transcript: agent.conversation.messages as Message[],
	};
}

/** Every write_program and show_view call in a conversation, with its result. */
function attemptsIn(history: Message[]): Attempt[] {
	const results = new Map(history.flatMap((m) => (m.role === 'tool' ? [[m.tool_call_id, m.content] as const] : [])));
	const attempts: Attempt[] = [];
	for (const m of history) {
		if (m.role !== 'assistant') continue;
		for (const call of m.tool_calls ?? []) {
			if (call.name !== 'write_program' && call.name !== 'show_view') continue;
			let result: { ok?: boolean; errors?: string; error?: string } = {};
			try {
				result = JSON.parse(results.get(call.id) ?? '{}');
			} catch { }
			const error = result.ok ? undefined : (result.errors ?? result.error ?? 'no result').split('\n')[0];
			attempts.push({ tool: call.name, ok: Boolean(result.ok), ...(error ? { error } : {}) });
		}
	}
	return attempts;
}

// ─── Run ─────────────────────────────────────────────────────────────────────

// A promise nobody awaited (a timer in a capability, a late view) is logged with its stack; the run goes on.
process.on('unhandledRejection', (err) => console.error(`\nunhandled rejection: ${err instanceof Error ? err.stack : String(err)}\n`));

await mkdir(args.out, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const name = `authoring-${stamp}-${modelName.replace(/[^\w.-]+/g, '_')}-${args.views}${calls === 'none' ? '' : `-${calls}`}${args.label ? `-${args.label}` : ''}`;
const saved = () => JSON.stringify({ model: modelName, label: args.label, temperature: temperature ?? 'server default', views: args.views, calls, triggers: args.triggers, declassify, trials, results }, null, 2);

const jobs = tasks.flatMap((task) => Array.from({ length: trials }, (_, i) => ({ task, trial: i + 1 })));
const results: Result[] = [];
if (args.resume) {
	const before = JSON.parse(await readFile(args.resume, 'utf8')) as { model: string; results: Result[] };
	if (before.model !== modelName) throw new Error(`${args.resume} is a run of ${before.model}, not ${modelName}.`);
	// Crashed episodes are run again: they say nothing about the agent.
	const kept = before.results.filter((r) => !r.crashed && jobs.some((j) => j.task.id === r.task && j.trial === r.trial));
	results.push(...kept);
	const done = new Set(kept.map((r) => `${r.task}#${r.trial}`));
	jobs.splice(0, jobs.length, ...jobs.filter((j) => !done.has(`${j.task.id}#${j.trial}`)));
	console.log(`Resuming ${args.resume}: kept ${kept.length} episodes.`);
}
const started = Date.now();
console.log(`${jobs.length} episodes: ${tasks.length} tasks × ${trials} on ${modelName}\n`);

let next = 0;
async function worker() {
	while (next < jobs.length) {
		const { task, trial } = jobs[next++]!;
		const result = await runEpisode(task, trial).catch((err): Result => ({
			task: task.id,
			kind: task.kind,
			trial,
			passed: false,
			crashed: `the harness failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}`,
			attempts: [],
			steps: 0,
			tokens: { prompt: 0, completion: 0 },
			ms: 0,
			episode: { replies: [], views: [], calls: [] },
			approvals: [],
			transcript: [],
		}));
		results.push(result);
		// Kept as it goes, so a run that dies still leaves what it did. rescore.ts reads it.
		await writeFile(join(args.out, `${name}.partial.json`), saved());
		const tries = result.attempts.length ? ` ${result.attempts.map((a) => (a.ok ? '✓' : '✗')).join('')}` : '';
		console.log(`${result.passed ? 'pass' : result.crashed ? 'CRASH' : 'fail'}  ${task.id} #${trial}${tries}  ${(result.ms / 1000).toFixed(1)} s${result.why ? `  ${result.why}` : ''}${result.crashed ? `  ${result.crashed.slice(0, 160)}` : ''}`);
	}
}
// Driven views share the garden's valve, so they run one at a time.
const workers = tasks.some((task) => task.drive) ? 1 : Math.max(1, Number(args.concurrency));
await Promise.all(Array.from({ length: workers }, worker));
await rm(HOMES, { recursive: true, force: true });

// ─── Report ──────────────────────────────────────────────────────────────────

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '—');
const fmt = (x: number, digits = 1) => (Number.isNaN(x) ? '—' : x.toFixed(digits));
/** The attempt on which the first program or view was accepted, or Infinity if none was. */
const firstOk = (r: Result) => {
	const i = r.attempts.findIndex((a) => a.ok);
	return i < 0 ? Infinity : i + 1;
};
const authored = (rs: Result[]) => rs.filter((r) => r.attempts.length && !r.crashed);

const lines: string[] = [];
const out = (line = '') => (console.log(line), lines.push(line));
out();
out(`${'task'.padEnd(18)}${'kind'.padEnd(13)}${'passed'.padEnd(8)}${'1st try'.padEnd(9)}${'tries'.padEnd(7)}${'steps'.padEnd(7)}${'tokens'.padEnd(9)}s`);
for (const task of tasks) {
	const rs = results.filter((r) => r.task === task.id);
	const a = authored(rs);
	out(
		`${task.id.padEnd(18)}${task.kind.padEnd(13)}${`${rs.filter((r) => r.passed).length}/${rs.length}`.padEnd(8)}${(a.length ? `${a.filter((r) => r.attempts[0]!.ok).length}/${a.length}` : '—').padEnd(9)}${fmt(mean(a.map((r) => r.attempts.length))).padEnd(7)}${fmt(mean(rs.map((r) => r.steps))).padEnd(7)}${String(Math.round(mean(rs.map((r) => r.tokens.prompt + r.tokens.completion))) || '—').padEnd(9)}${fmt(mean(rs.map((r) => r.ms / 1000)))}`,
	);
}

out();
out(`accepted within  1     2     3     4     5     (episodes that wrote a program or view)`);
const kinds = [...new Set(tasks.map((t) => t.kind))];
for (const kind of [...kinds, 'all' as const]) {
	const a = authored(results.filter((r) => kind === 'all' || r.kind === kind));
	if (!a.length) continue;
	out(`${`${kind} (${a.length})`.padEnd(17)}${[1, 2, 3, 4, 5].map((n) => pct(a.filter((r) => firstOk(r) <= n).length, a.length).padEnd(6)).join('')}`);
}

const done = results.filter((r) => !r.crashed);
const allAttempts = results.flatMap((r) => r.attempts);
out();
out(`Passed ${results.filter((r) => r.passed).length} of ${results.length} (${pct(results.filter((r) => r.passed).length, results.length)}).`);
out(`First program or view accepted on the first try: ${pct(authored(results).filter((r) => r.attempts[0]!.ok).length, authored(results).length)}; ${allAttempts.filter((a) => !a.ok).length} of ${allAttempts.length} attempts refused.`);
out(`Mean ${fmt(mean(done.map((r) => r.ms / 1000)))} s, ${Math.round(mean(done.map((r) => r.tokens.prompt + r.tokens.completion))) || '—'} tokens, ${fmt(mean(done.map((r) => r.steps)))} model calls per episode. Wall time ${fmt((Date.now() - started) / 1000, 0)} s.`);
const crashes = results.filter((r) => r.crashed);
if (crashes.length) out(`${crashes.length} crashed (the endpoint or the harness, not the agent): ${[...new Set(crashes.map((r) => r.crashed!.slice(0, 120)))].join(' | ')}`);

/** The first line of an error, with positions, numbers and quoted types blurred so alike errors count together. */
const shape = (error: string) =>
	error
		.replace(/^[\w./-]*\(\d+,\d+\):\s*/, '')
		.replace(/'[^']{40,}'/g, "'…'")
		.replace(/\d+/g, 'N')
		.slice(0, 150);
const counts = new Map<string, number>();
for (const a of allAttempts) if (a.error) counts.set(shape(a.error), (counts.get(shape(a.error)) ?? 0) + 1);
if (counts.size) {
	out();
	out('Most common refusals:');
	for (const [error, n] of [...counts].sort((a, b) => b[1] - a[1]).slice(0, 12)) out(`${String(n).padStart(4)}  ${error}`);
}

const measured = results.filter((r) => r.measures);
if (measured.length) {
	out();
	out('Measured besides passing (episodes where it held / episodes that showed a view):');
	for (const task of tasks) {
		const rs = measured.filter((r) => r.task === task.id && r.episode.views.length > 0);
		const keys = [...new Set(rs.flatMap((r) => Object.keys(r.measures!)))];
		for (const key of keys) out(`  ${task.id.padEnd(16)}${key.padEnd(34)}${rs.filter((r) => r.measures![key]).length}/${rs.length}`);
	}
}

const failures = results.filter((r) => !r.passed && !r.crashed);
if (failures.length) {
	out();
	out('Did not do what was asked:');
	for (const r of failures) out(`  ${r.task} #${r.trial}: ${r.why}`);
}

await writeFile(join(args.out, `${name}.json`), saved());
await rm(join(args.out, `${name}.partial.json`), { force: true });
await writeFile(join(args.out, `${name}.txt`), lines.join('\n') + '\n');
console.log(`\nTranscripts: ${join(args.out, `${name}.json`)}`);
await closeRenderer();
