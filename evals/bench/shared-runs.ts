import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

// How much work capability runs cost when several readers want the same data,
// as parallel agents and open views do. No model: it drives the runtime
// directly, so main and a branch can be compared on equal terms:
//
//   npx tsx evals/bench/shared-runs.ts --root .proto-home/main-tree
//   npx tsx evals/bench/shared-runs.ts --root .
//
// Scenarios:
//   poll      N readers of one telemetry-like stream (a 50 ms poll that costs
//             about 2 ms of CPU), 10 values each
//   program   the same, read through N programs in the sandbox
//   request   N readers of one 100 ms request at once
//   overhead  one reader of a stream that gives values as fast as it can

const { values: args } = parseArgs({
  options: {
    root: { type: 'string', default: '.' },
    readers: { type: 'string', default: '1,4,16' },
    repeat: { type: 'string', default: '3' },
  },
});

const ROOT = resolve(args.root);
const READERS = args.readers.split(',').map(Number);
const REPEAT = Number(args.repeat);
const core = await import(join(ROOT, 'packages', 'core', 'src', 'index.ts'));

/** Counters the bench capabilities add to; capabilities run in this process. */
type Counters = { starts: number; polls: number };
const counters: Counters = ((globalThis as { __bench?: Counters }).__bench = { starts: 0, polls: 0 });

const CAPS = join(ROOT, '.proto-home', 'bench-caps');
const HOMES = join(ROOT, '.proto-home', 'bench-homes');
// The definers come from the checkout being measured, not from whichever
// @ajit/core node_modules resolves to: the contract itself may differ.
const DEFINE = join(ROOT, 'packages', 'core', 'src', 'define.ts');
// Works against a checkout with capability({ gives }) and one with request()/stream(), for comparisons.
const HEADER = `import { z } from 'zod';\nimport * as define from ${JSON.stringify(DEFINE)};\nconst define_ = define as any;\nconst one = (d: any) => (define_.request ? define_.request(d) : define_.capability({ ...d, gives: 'one' }));\nconst many = (d: any) => (define_.stream ? define_.stream(d) : define_.capability({ ...d, gives: 'many' }));\nconst counters = (globalThis as any).__bench;\n`;
const CAP_SOURCES: Record<string, string> = {
  poll: `${HEADER}
export default many({
  description: 'Polls every 50 ms; each poll costs about 2 ms of CPU',
  external: false,
  output: z.object({ i: z.number(), load: z.number() }),
  run: async function* (_input, { signal }) {
    counters.starts++;
    for (let i = 0; !signal.aborted; i++) {
      counters.polls++;
      const until = performance.now() + 2;
      let load = 0;
      while (performance.now() < until) load = (load + Math.random()) % 100;
      yield { i, load };
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  },
});`,
  fetch: `${HEADER}
export default one({
  description: 'Answers after 100 ms, like a network call',
  external: false,
  output: z.object({ ok: z.boolean() }),
  run: async () => {
    counters.starts++;
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { ok: true };
  },
});`,
  fast: `${HEADER}
export default many({
  description: 'Gives values as fast as it can',
  external: false,
  output: z.object({ i: z.number() }),
  run: async function* (_input, { signal }) {
    counters.starts++;
    for (let i = 0; !signal.aborted; i++) {
      yield { i };
      if (i % 100 === 0) await new Promise((resolve) => setImmediate(resolve));
    }
  },
});`,
};

await rm(CAPS, { recursive: true, force: true });
await mkdir(join(CAPS, 'bench'), { recursive: true });
for (const [name, source] of Object.entries(CAP_SOURCES)) {
  await writeFile(join(CAPS, 'bench', `${name}.ts`), source);
}
core.configure({ caps: CAPS, homes: HOMES });
const caps = await core.loadCaps(CAPS);
const quiet = { ask: async () => 'once', show: () => {}, say: () => {}, log: () => {} };
const OWNER = 'bench';

const saved = await core.saveProgram(OWNER, ['bench'], 'watch', `import poll from 'caps/bench/poll';
export default async function* () { for await (const value of poll()) yield value.load; }`);
if (!saved.ok) {
  throw new Error(saved.errors);
}

type Sample = { starts: number; polls: number; wallMs: number; cpuMs: number; values: number };

/** Runs `readers` collects at once on a fresh runtime and measures them. */
async function measure(name: string, readers: number, maxValues: number): Promise<Sample> {
  const runtime = new core.Runtime(caps, quiet);
  counters.starts = 0;
  counters.polls = 0;
  const cpu = process.cpuUsage();
  const started = performance.now();
  const runs = await Promise.all(
    Array.from({ length: readers }, () => runtime.collect({ who: core.ROOT, owner: OWNER, name, maxValues, limit: 30_000 })),
  );
  const wallMs = performance.now() - started;
  const used = process.cpuUsage(cpu);
  // Let aborted runs stop before the next sample.
  await new Promise((resolve) => setTimeout(resolve, 120));
  for (const run of runs) {
    if (run.ending.kind !== 'complete') {
      throw new Error(`${name}: a run ended ${run.ending.kind}: ${String((run.ending as { error?: unknown }).error)}`);
    }
  }
  return {
    starts: counters.starts,
    polls: counters.polls,
    wallMs,
    cpuMs: (used.user + used.system) / 1000,
    values: runs.reduce((sum, run) => sum + run.values.length, 0),
  };
}

/** The median of each field over `REPEAT` samples. */
async function median(name: string, readers: number, maxValues: number): Promise<Sample> {
  const samples: Sample[] = [];
  for (let i = 0; i < REPEAT; i++) {
    samples.push(await measure(name, readers, maxValues));
  }
  const mid = (pick: (sample: Sample) => number) => samples.map(pick).sort((a, b) => a - b)[Math.floor(samples.length / 2)]!;
  return { starts: mid((s) => s.starts), polls: mid((s) => s.polls), wallMs: mid((s) => s.wallMs), cpuMs: mid((s) => s.cpuMs), values: mid((s) => s.values) };
}

const rows: string[] = [];
const row = (scenario: string, readers: number, sample: Sample, extra = '') => {
  rows.push(
    `| ${scenario} | ${readers} | ${sample.starts} | ${sample.polls || ''} | ${sample.cpuMs.toFixed(0)} | ${sample.wallMs.toFixed(0)} | ${extra} |`,
  );
};

for (const readers of READERS) {
  row('poll', readers, await median('caps/bench/poll', readers, 10));
}
for (const readers of READERS) {
  row('program', readers, await median('watch', readers, 10));
}
for (const readers of READERS) {
  row('request', readers, await median('caps/bench/fetch', readers, 1));
}
const overhead = await median('caps/bench/fast', 1, 20_000);
row('overhead', 1, overhead, `${((overhead.wallMs * 1000) / overhead.values).toFixed(1)} µs per value`);

console.log(`Root: ${ROOT}. Medians of ${REPEAT}.\n`);
console.log('| Scenario | Readers | Capability starts | Polls | CPU ms | Wall ms | |');
console.log('|---|---|---|---|---|---|---|');
console.log(rows.join('\n'));
await rm(CAPS, { recursive: true, force: true });
await rm(HOMES, { recursive: true, force: true });
