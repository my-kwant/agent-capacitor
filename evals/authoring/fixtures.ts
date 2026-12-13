import type { Capability } from '@ajit/core';

// Fixed data for the real capabilities. Only `run` is replaced, so the agent's
// prompt, the zod it reads and the typecheck are exactly what the app uses.
// Every call is recorded for the tasks' checks.

export type CallRecord = { name: string; input: unknown };

const SHARES = [
  { name: 'photos', usedGB: 812, quotaGB: 1000 },
  { name: 'backups', usedGB: 1930, quotaGB: 2000 },
  { name: 'media', usedGB: 2410, quotaGB: 4000 },
  { name: 'documents', usedGB: 38, quotaGB: 200 },
];

const QUOTES: Record<string, { price: number; changePercent: number; volume: number }> = {
  AAPL: { price: 394.92, changePercent: 2.14, volume: 41_200_000 },
  NVDA: { price: 181.27, changePercent: -4.81, volume: 38_900_000 },
  MSFT: { price: 512.6, changePercent: -0.83, volume: 17_300_000 },
  TSLA: { price: 288.15, changePercent: 7.62, volume: 52_100_000 },
  AMD: { price: 142.33, changePercent: 5.05, volume: 29_800_000 },
  META: { price: 701.44, changePercent: -3.37, volume: 12_600_000 },
};

const MOVERS = ['TSLA', 'AMD', 'NVDA', 'META', 'AAPL', 'MSFT'].map((symbol) => ({ symbol, changePercent: QUOTES[symbol]!.changePercent, price: QUOTES[symbol]!.price }));

/** The top headline for each symbol a fan-out should find. */
export const HEADLINES: Record<string, string> = {
  TSLA: 'Tesla jumps as robotaxi permits widen',
  AMD: 'AMD wins hyperscaler GPU order',
  NVDA: 'Nvidia slides on export review',
  META: 'Meta falls after ad pricing warning',
  AAPL: 'Apple climbs on services record',
  MSFT: 'Microsoft dips as capex guidance rises',
};

/** Brooklyn's afternoon rain peaks at 70% at 15:00. */
const HOURS = Array.from({ length: 48 }, (_, h) => ({
  time: `2026-12-${String(12 + Math.floor(h / 24)).padStart(2, '0')}T${String(h % 24).padStart(2, '0')}:00:00-05:00`,
  temperatureC: [4.8, 4.1, 3.6, 3.2, 2.9, 2.7, 2.6, 2.5, 3.1, 4.4, 5.8, 7.0, 7.9, 8.5, 8.8, 8.6, 7.7, 6.4, 5.2, 4.0, 3.1, 2.4, 2.0, 1.7][h % 24]!,
  humidityPercent: 63,
  windKmh: 12,
  rainChancePercent: [1, 1, 1, 0, 0, 0, 2, 2, 5, 10, 15, 25, 40, 55, 65, 70, 50, 30, 15, 5, 2, 1, 1, 1][h % 24]!,
}));

/** Host CPU loads for successive readings: the mean of the first five is 30. */
const LOADS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 95];

const host = (i: number) => ({
  os: { hostName: 'workstation', name: 'Ubuntu', kernel: '7.0.0-48-generic', arch: 'x64' },
  cpu: { name: 'AMD Ryzen 5 9600X 6-Core Processor', threads: 12, loadPercent: LOADS[i % LOADS.length]!, clockGHz: 3.69 },
  memory: { usedGiB: 16.1, totalGiB: 30, usedPercent: 53.7 },
  swap: { usedGiB: 1.3, totalGiB: 8 },
});

const nas = (i: number) => ({ cpuPercent: 40 + (i % 3), memoryPercent: 88, tempC: 43 });

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<boolean>((resolve) => {
    if (signal.aborted) return resolve(false);
    const timer = setTimeout(() => resolve(true), ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve(false)), { once: true });
  });

type Run = (input: any, opts: { signal: AbortSignal }) => unknown;

const RUNS: Record<string, Run> = {
  'nas/shares': async () => ({ shares: SHARES }),
  // Streams keep the real pace (the NAS about every second, the host at its
  // pollIntervalMs), so a run's time limit bites here as it would in the app.
  'nas/telemetry': async function* (_input, { signal }) {
    for (let i = 0; await pause(i === 0 ? 0 : 1000, signal); i++) yield nas(i);
  },
  'nas/restart': async () => ({ restarted: true }),
  'host/telemetry': async function* (input, { signal }) {
    const pollIntervalMs = (input as { pollIntervalMs?: number } | undefined)?.pollIntervalMs ?? 2000;
    for (let i = 0; await pause(i === 0 ? 0 : pollIntervalMs, signal); i++) yield host(i);
  },
  'finnapi/quote': async ({ symbol }) => {
    const quote = QUOTES[String(symbol).toUpperCase()];
    if (!quote) throw new Error(`Unknown symbol ${symbol}`);
    return { symbol: String(symbol).toUpperCase(), ...quote };
  },
  'finnapi/movers': async ({ count }) => ({ movers: MOVERS.slice(0, count ?? 6) }),
  'brave/news': async ({ query, count }) => {
    const symbol = Object.keys(HEADLINES).find((s) => new RegExp(`\\b${s}\\b`, 'i').test(String(query)));
    const title = symbol ? HEADLINES[symbol]! : `Markets steady as investors weigh "${query}"`;
    const generic = [
      { url: `https://news.example/${encodeURIComponent(String(query))}/1`, title, snippets: [`${title}.`] },
      { url: `https://news.example/${encodeURIComponent(String(query))}/2`, title: `More on ${query}`, snippets: ['Background coverage.'] },
    ];
    return { grounding: { generic: generic.slice(0, count ?? 10) } };
  },
  'weather/hourly': async ({ hours }) => ({ hours: HOURS.slice(0, hours ?? 12) }),
};

/** The real capabilities with fixed data; `calls` records every call, in order. */
export function withFixtures(caps: Map<string, Capability>, calls: CallRecord[]): Map<string, Capability> {
  const fixed = new Map<string, Capability>();
  for (const [name, cap] of caps) {
    const run = RUNS[name];
    if (!run) throw new Error(`No fixture for caps/${name}: add one to evals/authoring/fixtures.ts.`);
    const recorded: Run =
      cap.invokable.type === 'stream'
        ? async function* (input, opts) {
            calls.push({ name, input });
            yield* run(input, opts) as AsyncIterable<unknown>;
          }
        : async (input, opts) => {
            calls.push({ name, input });
            return run(input, opts);
          };
    fixed.set(name, { ...cap, invokable: { ...cap.invokable, run: recorded } as Capability['invokable'] });
  }
  return fixed;
}
