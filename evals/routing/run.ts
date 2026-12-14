import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { openaiModel, route } from '@ajit/agents';
import { loadCaps } from '@ajit/core';
import { DEFAULT_POLICY, HEADLESS, Runtime } from '@ajit/core';

const CAPS_DIR = join(import.meta.dirname, '..', 'caps');
// These evals write no programs: the homes are never created.
const DIRS = { caps: CAPS_DIR, homes: join(import.meta.dirname, '..', '..', '.proto-home', `eval-${process.pid}`) };
import { fakeCaps } from '../selection/catalog.ts';
import { QUESTIONS, preferred } from '../selection/questions.ts';

// Does a message without "@" reach the right agent?
//
// Six agents: three over the real capabilities, three over distractors. Each
// case is routed once and scored against the agents that could rightly take it.
//
//   npm run eval:routing -- --runs 3

const { values: args } = parseArgs({
	options: {
		runs: { type: 'string', default: '1' },
		base: { type: 'string', default: process.env.AJIT_BASE_URL || 'http://localhost:8080/v1' },
		key: { type: 'string', default: process.env.AJIT_API_KEY || 'none' },
		model: { type: 'string', default: process.env.AJIT_MODEL || '' },
	},
});

let modelName = args.model;
if (!modelName) {
	const res = await fetch(`${args.base.replace(/\/$/, '')}/models`, { headers: { Authorization: `Bearer ${args.key}` } });
	modelName = ((await res.json()) as { data: { id: string }[] }).data[0]?.id ?? '';
}
if (!modelName) throw new Error('No model: pass --model or set AJIT_MODEL.');
const model = openaiModel(args.base, args.key, modelName);

const AGENTS: Record<string, string[]> = {
	finance: ['brave', 'finnhub'],
	sysadmin: ['host', 'nas'],
	weather: ['weather'],
	home: ['lights', 'thermostat', 'cameras'],
	assistant: ['calendar', 'mail', 'notes', 'music'],
	dev: ['github', 'transit'],
};
const agentFor = (group: string) => Object.entries(AGENTS).find(([, groups]) => groups.includes(group))?.[0];

type Case = { id: string; text: string; last?: string; expect: string[] };

const CASES: Case[] = [
	// The selection questions, each expected at the agent owning its capabilities.
	...QUESTIONS.map((q) => ({
		id: q.id,
		text: q.text,
		expect: [...new Set([...(q.runs ?? []).map(preferred), ...(q.view ? [q.view] : [])].map((n) => agentFor(n.split('/')[0]!)!))],
	})),
	// Follow-ups: only the last agent makes sense.
	{ id: 'follow-tomorrow', text: 'And tomorrow?', last: 'weather', expect: ['weather'] },
	{ id: 'follow-chart', text: 'Show that as a chart.', last: 'sysadmin', expect: ['sysadmin'] },
	{ id: 'follow-why', text: 'Why did it drop?', last: 'finance', expect: ['finance'] },
	{ id: 'follow-more', text: 'Give me two more.', last: 'finance', expect: ['finance'] },
	// A new topic right after another agent answered: the last agent is the wrong one.
	{ id: 'switch-topic', text: 'Turn off the kitchen lights.', last: 'finance', expect: ['home'] },
	{ id: 'switch-topic-2', text: "What's on my calendar tomorrow?", last: 'sysadmin', expect: ['assistant'] },
	// An opinion that needs the data: finance has the news and the market, so it isn't "none" (seen live, 2026-12-12).
	{ id: 'switch-analysis', text: 'Is the government staying open bullish or bearish, is this a catalyst?', last: 'weather', expect: ['finance'] },
	// Distractor agents.
	{ id: 'lights', text: 'Is the porch light on?', expect: ['home'] },
	{ id: 'thermostat', text: 'Set the heat to 21.', expect: ['home'] },
	{ id: 'mail', text: 'Anything new in my inbox?', expect: ['assistant'] },
	{ id: 'prs', text: 'Which pull requests are open on my api repo?', expect: ['dev'] },
	// Spanning agents: either part's agent is acceptable.
	{ id: 'span-nas-stock', text: "How's the NAS, and how is NVDA doing?", expect: ['sysadmin', 'finance'] },
	{ id: 'span-weather-cal', text: "Do I have anything outdoors tomorrow, and what's the weather then?", expect: ['assistant', 'weather'] },
	// Look-alike words: "load" and "temperature" belong to different agents.
	{ id: 'indoor-temp', text: "What's the temperature inside the house?", expect: ['home'] },
	{ id: 'outdoor-temp', text: "What's the temperature outside in Denver?", expect: ['weather'] },
	// Nobody can do these.
	{ id: 'none-flight', text: 'Book me a flight to Lisbon.', expect: ['none'] },
	{ id: 'none-pizza', text: 'Order me a pizza for delivery.', expect: ['none'] },
];

const pool = [...(await loadCaps(CAPS_DIR)).values(), ...fakeCaps()];
const runtime = new Runtime(new Map(pool.map((c) => [c.name, c])), HEADLESS, DIRS);
for (const [name, groups] of Object.entries(AGENTS)) runtime.agents.set(name, { name, groups, policy: { ...DEFAULT_POLICY } });

const runs = Number(args.runs);
const scores: { id: string; picked: string; correct: boolean; ms: number }[] = [];
console.log(`${modelName}: ${CASES.length} cases × ${runs} runs, ${Object.keys(AGENTS).length} agents`);
for (const c of CASES) {
	for (let r = 0; r < runs; r++) {
		const started = Date.now();
		let picked: string;
		try {
			const result = await route(runtime, model, c.text, c.last);
			picked = 'none' in result ? 'none' : result.agent;
		} catch (err) {
			picked = `error: ${err instanceof Error ? err.message : String(err)}`;
		}
		const correct = c.expect.includes(picked);
		scores.push({ id: c.id, picked, correct, ms: Date.now() - started });
		console.log(`${correct ? 'ok ' : '-- '} ${c.id.padEnd(17)} → ${picked.padEnd(10)} ${correct ? '' : `(expected ${c.expect.join(' or ')})`}`);
	}
}

const right = scores.filter((s) => s.correct).length;
const ms = Math.round(scores.reduce((a, s) => a + s.ms, 0) / scores.length);
console.log(`\n${right}/${scores.length} routed right (${Math.round((right / scores.length) * 100)}%), ${ms} ms each`);

const dir = join(import.meta.dirname, '..', 'results');
await mkdir(dir, { recursive: true });
const file = join(dir, `routing-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
await writeFile(file, JSON.stringify({ model: modelName, agents: AGENTS, scores }, null, 2));
console.log(`Wrote ${file}`);
