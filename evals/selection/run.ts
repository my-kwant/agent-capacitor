import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import OpenAI from 'openai';
import { systemPrompt, TOOLS, type Listing } from '@ajit/agents';
import { loadCaps, type Capability } from '@ajit/core';
import { DEFAULT_POLICY, HEADLESS, Runtime } from '@ajit/core';

const CAPS_DIR = join(import.meta.dirname, '..', 'caps');
import { fakeCaps } from './catalog.ts';
import { QUESTIONS, accepted, preferred, type Question } from './questions.ts';

// Does the model pick the right capabilities as its catalog grows?
//
// For each question, catalog size and listing style, builds an agent with
// exactly that many capabilities (the right ones, plus distractors), sends the
// question once, and scores the first reply. Nothing runs: only the choice is
// measured.
//
//   npm run eval:selection -- --sizes 5,15,40 --listing full,slim --runs 1

const { values: args } = parseArgs({
  options: {
    sizes: { type: 'string', default: '5,15,40' },
    listing: { type: 'string', default: 'full,slim' },
    runs: { type: 'string', default: '1' },
    only: { type: 'string' },
    base: { type: 'string', default: process.env.AJIT_BASE_URL || 'http://localhost:8080/v1' },
    key: { type: 'string', default: process.env.AJIT_API_KEY || 'none' },
    model: { type: 'string', default: process.env.AJIT_MODEL || '' },
  },
});

const client = new OpenAI({ baseURL: args.base, apiKey: args.key });
const model: string = args.model || (await client.models.list()).data[0]?.id || "";
if (!model) throw new Error('No model: pass --model or set AJIT_MODEL.');

const sizes = args.sizes.split(',').map(Number);
const listings = args.listing.split(',') as Listing[];
const runs = Number(args.runs);
const questions = args.only ? QUESTIONS.filter((q) => args.only!.split(',').includes(q.id)) : QUESTIONS;

const real = [...(await loadCaps(CAPS_DIR)).values()];
const pool = [...real, ...fakeCaps()];
const byName = new Map(pool.map((c) => [c.name, c]));

/** A small seeded generator, so every listing style sees the same catalog. */
function random(seed: string) {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: T[], next: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** The right capabilities, then distractors, shuffled so position gives nothing away. */
function catalogFor(question: Question, size: number): Capability[] {
  const next = random(`${question.id}/${size}`);
  const needed = [...new Set([...(question.runs ?? []).map(preferred), ...(question.view ? [question.view] : [])])].map((n) => byName.get(n)!);
  const rest = shuffle(pool.filter((c) => !needed.includes(c)), next).slice(0, Math.max(0, size - needed.length));
  return shuffle([...needed, ...rest], next);
}

type Score = {
  question: string;
  size: number;
  listing: Listing;
  /** Ran every expected capability as often as asked, and showed the expected view. */
  correct: boolean;
  /** Ran or showed a capability the question didn't need. */
  wrong: string[];
  missing: string[];
  wroteProgram: boolean;
  /** Answered without calling anything. */
  noCall: boolean;
  /** Of the direct runs, how many had input that parses. */
  validInputs: number;
  runs: number;
  promptTokens: number;
  ms: number;
  calls: string[];
  error?: string;
};

async function ask(question: Question, size: number, listing: Listing): Promise<Score> {
  const caps = catalogFor(question, size);
  const runtime = new Runtime(new Map(caps.map((c) => [c.name, c])), HEADLESS);
  const agent = { name: 'eval', groups: [...new Set(caps.map((c) => c.group))], policy: { ...DEFAULT_POLICY } };
  runtime.agents.set(agent.name, agent);
  const system = await systemPrompt(runtime, agent, listing);

  const started = Date.now();
  const base: Omit<Score, 'correct' | 'wrong' | 'missing' | 'wroteProgram' | 'noCall' | 'validInputs' | 'runs' | 'calls'> = {
    question: question.id,
    size,
    listing,
    promptTokens: 0,
    ms: 0,
  };
  try {
    const response = await client.chat.completions.create({
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: question.text },
      ],
      tools: TOOLS.map((t) => ({ type: 'function' as const, function: t })),
      max_tokens: 4096,
    });
    const calls = (response.choices[0]?.message.tool_calls ?? []).flatMap((c) =>
      c.type === 'function' ? [{ name: c.function.name, args: safeJson(c.function.arguments) }] : [],
    );

    const ran: string[] = [];
    let validInputs = 0;
    const shown: string[] = [];
    for (const call of calls) {
      const target = String((call.name === 'show_view' ? call.args.program : call.args.name) ?? '').replace(/^caps\//, '');
      if (call.name === 'run_program' && byName.has(target)) {
        ran.push(target);
        const input = caps.find((c) => c.name === target)?.invokable.input;
        if (!input || input.safeParse(call.args.input ?? {}).success) validInputs++;
      }
      if (call.name === 'show_view' && byName.has(target)) shown.push(target);
    }

    // Each run fills the first open slot that accepts it; what is left open is missing.
    const expected = question.runs ?? [];
    const open = [...expected];
    for (const name of ran) {
      const i = open.findIndex((slot) => accepted(slot).includes(name));
      if (i >= 0) open.splice(i, 1);
    }
    const missing = open.map((slot) => accepted(slot).join('|'));
    if (question.view && !shown.includes(question.view)) missing.push(`view:${question.view}`);
    const allowed = new Set([...expected.flatMap(accepted), ...(question.view ? [question.view] : [])]);
    const wrong = [...ran, ...shown].filter((n) => !allowed.has(n));

    return {
      ...base,
      correct: missing.length === 0 && wrong.length === 0,
      wrong,
      missing,
      wroteProgram: calls.some((c) => c.name === 'write_program'),
      noCall: calls.length === 0,
      validInputs,
      runs: ran.length,
      promptTokens: response.usage?.prompt_tokens ?? 0,
      ms: Date.now() - started,
      calls: calls.map((c) => `${c.name}(${JSON.stringify(c.args).slice(0, 80)})`),
    };
  } catch (err) {
    return {
      ...base,
      correct: false,
      wrong: [],
      missing: [],
      wroteProgram: false,
      noCall: true,
      validInputs: 0,
      runs: 0,
      calls: [],
      ms: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function safeJson(text: string): Record<string, any> {
  try {
    return JSON.parse(text || '{}');
  } catch {
    return {};
  }
}

const scores: Score[] = [];
const total = sizes.length * listings.length * questions.length * runs;
console.log(`${model}: ${questions.length} questions × sizes ${sizes.join(',')} × ${listings.join(',')} × ${runs} = ${total} requests`);
for (const size of sizes) {
  for (const listing of listings) {
    for (const question of questions) {
      for (let r = 0; r < runs; r++) {
        const score = await ask(question, size, listing);
        scores.push(score);
        const mark = score.error ? 'ERR' : score.correct ? 'ok ' : '-- ';
        console.log(
          `${mark} ${String(size).padStart(2)} ${listing.padEnd(4)} ${question.id.padEnd(17)} ${score.calls.join(' ') || '(no call)'}${score.error ? ` ${score.error}` : ''}`,
        );
      }
    }
  }
}

// ─── Summary ──────────────────────────────────────────────────────────────────

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '-');
console.log(`\n size listing  correct  wrong-cap  missed  program  no-call  valid-input  prompt-tok   ms`);
for (const size of sizes) {
  for (const listing of listings) {
    const group = scores.filter((s) => s.size === size && s.listing === listing);
    const n = group.length;
    const runsTotal = group.reduce((a, s) => a + s.runs, 0);
    const row = [
      String(size).padStart(5),
      listing.padEnd(8),
      pct(group.filter((s) => s.correct).length, n).padStart(7),
      pct(group.filter((s) => s.wrong.length).length, n).padStart(10),
      pct(group.filter((s) => s.missing.length).length, n).padStart(7),
      pct(group.filter((s) => s.wroteProgram).length, n).padStart(8),
      pct(group.filter((s) => s.noCall).length, n).padStart(8),
      pct(group.reduce((a, s) => a + s.validInputs, 0), runsTotal).padStart(12),
      String(Math.round(group.reduce((a, s) => a + s.promptTokens, 0) / n)).padStart(11),
      String(Math.round(group.reduce((a, s) => a + s.ms, 0) / n)).padStart(6),
    ];
    console.log(row.join(' '));
  }
}

const dir = join(import.meta.dirname, '..', 'results');
await mkdir(dir, { recursive: true });
const file = join(dir, `selection-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
await writeFile(file, JSON.stringify({ model, sizes, listings, runs, scores }, null, 2));
console.log(`\nWrote ${file}`);
