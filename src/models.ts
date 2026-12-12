import OpenAI from 'openai';
import type { CallOptions, Message, Model, Reply } from './agent.ts';
import { ROUTER } from './router.ts';

/** a-jit's messages in the OpenAI shape, which strict endpoints (Claude's among them) require. */
function toOpenAI(messages: Message[]): OpenAI.Chat.ChatCompletionMessageParam[] {
  return messages.map((m) =>
    m.role === 'assistant' && m.tool_calls?.length
      ? {
          role: 'assistant',
          content: m.content,
          tool_calls: m.tool_calls.map(
            (c) => (c.raw as OpenAI.Chat.ChatCompletionMessageToolCall | undefined) ?? { id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.arguments || '{}' } },
          ),
        }
      : m.role === 'assistant'
        ? { role: 'assistant', content: m.content ?? '' }
        : m,
  );
}

/** Any OpenAI-compatible endpoint: Strata, LM Studio, OpenRouter, Claude's API. */
export function openaiModel(baseURL: string, apiKey: string, model: string): Model {
  const client = new OpenAI({ baseURL, apiKey });
  return {
    async complete(_agent, messages, specs, options: CallOptions = {}) {
      const tools = specs.map((t) => ({ type: 'function' as const, function: t }));
      const response = await client.chat.completions.create({
        model,
        messages: toOpenAI(messages),
        tools,
        max_tokens: options.maxTokens ?? 4096,
        ...(options.reasoning ? { reasoning_effort: options.reasoning as any } : {}),
        ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
      });
      const reply = response.choices[0]?.message;
      if (!reply) throw new Error('The model sent no reply.');
      const calls = (reply.tool_calls ?? []).flatMap((c) => (c.type === 'function' ? [{ id: c.id, name: c.function.name, arguments: c.function.arguments, raw: c }] : []));
      return { content: reply.content ?? null, ...(calls.length ? { tool_calls: calls } : {}) };
    },
  };
}

// ─── Scripted ────────────────────────────────────────────────────────────────
// Stands in for a model, so the product can be seen and tested without one.
// Each script is a list of steps; a step sees the last tool result.

type Step = (last: any) => Reply;
type Script = { match: RegExp; agent?: RegExp; steps: Step[] };

let calls = 0;
const tool = (name: string, args: unknown): Reply => ({ content: null, tool_calls: [{ id: `call_${++calls}`, name, arguments: JSON.stringify(args) }] });
const say = (content: string): Reply => ({ content });

const DIGEST = `import { request, call } from 'a-jit';
import { z } from 'zod';
import news from 'caps/brave/news';
import movers from 'caps/finnapi/movers';

export default request({
  description: "This morning's biggest movers and the headline behind each",
  output: z.object({
    movers: z.array(z.object({ symbol: z.string(), changePercent: z.number(), price: z.number(), headline: z.string(), source: z.string() })),
  }),
  run: async () => {
    const { movers: top } = await call(movers, { count: 5 });
    const rows: { symbol: string; changePercent: number; price: number; headline: string; source: string }[] = [];
    for (const m of top) {
      const { grounding } = await call(news, { query: m.symbol, count: 3 });
      const top1 = grounding.generic[0];
      rows.push({ ...m, headline: top1?.title ?? '', source: top1 ? top1.url.replace(/^https?:\\/\\/(www\\.)?/, '').split('/')[0]! : '' });
    }
    return { movers: rows };
  },
});
`;

const HEALTH = `import { stream, call, values } from 'a-jit';
import { z } from 'zod';
import telemetry from 'caps/host/telemetry';
import nas from 'caps/nas/telemetry';

export default stream({
  description: 'This computer and the NAS, every two seconds',
  output: z.object({
    host: z.object({ name: z.string(), cpu: z.number(), memory: z.number(), memoryGiB: z.string() }),
    nas: z.object({ cpu: z.number(), memory: z.number(), tempC: z.number() }),
  }),
  run: async function* () {
    for await (const h of values(telemetry, { pollIntervalMs: 2000 })) {
      const n = await call(nas);
      yield {
        host: { name: h.os.hostName, cpu: h.cpu.loadPercent, memory: h.memory.usedPercent, memoryGiB: \`\${h.memory.usedGiB} / \${h.memory.totalGiB} GiB\` },
        nas: { cpu: n.cpuPercent, memory: n.memoryPercent, tempC: n.tempC },
      };
    }
  },
});
`;

const HEALTH_VIEW = `import { h } from 'preact';

const Bar = ({ label, value, warn = 80, suffix = '%' }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', margin: '3px 0' }}>
    <span style={{ width: '64px', color: '#7d8a93' }}>{label}</span>
    <div style={{ flex: 1, height: '8px', background: '#1d2328', borderRadius: '2px' }}>
      <div style={{ width: Math.min(100, value) + '%', height: '100%', borderRadius: '2px', background: value > warn ? '#e5534b' : '#57ab5a', transition: 'width .4s' }} />
    </div>
    <span style={{ width: '56px', textAlign: 'right' }}>{Math.round(value)}{suffix}</span>
  </div>
);

const Spark = ({ points }) => {
  if (points.length < 2) return null;
  const d = points.map((p, i) => \`\${(i / (points.length - 1)) * 200},\${30 - (p / 100) * 30}\`).join(' ');
  return <svg width="200" height="30" style={{ display: 'block', marginTop: '4px' }}><polyline points={d} fill="none" stroke="#6cb6ff" stroke-width="1.5" /></svg>;
};

export default function Health({ values, latest, status, error }) {
  if (status === 'error') return <div style={{ color: '#e5534b' }}>{error}</div>;
  if (!latest) return <div style={{ color: '#7d8a93' }}>connecting…</div>;
  const recent = values.slice(-40);
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '24px' }}>
      <section>
        <div style={{ marginBottom: '4px' }}>{latest.host.name} <span style={{ color: '#7d8a93' }}>this computer</span></div>
        <Bar label="cpu" value={latest.host.cpu} />
        <Bar label="memory" value={latest.host.memory} />
        <div style={{ color: '#7d8a93' }}>{latest.host.memoryGiB}</div>
        <Spark points={recent.map((v) => v.host.cpu)} />
      </section>
      <section>
        <div style={{ marginBottom: '4px' }}>nas</div>
        <Bar label="cpu" value={latest.nas.cpu} />
        <Bar label="memory" value={latest.nas.memory} />
        <Bar label="temp" value={latest.nas.tempC} warn={60} suffix="°C" />
        <Spark points={recent.map((v) => v.nas.cpu)} />
      </section>
    </div>
  );
}
`;

const SHARES = `import { request, call } from 'a-jit';
import { z } from 'zod';
import shares from 'caps/nas/shares';

export default request({
  description: 'NAS shares, fullest first',
  output: z.object({ shares: z.array(z.object({ name: z.string(), percent: z.number(), freeGB: z.number() })) }),
  run: async () => {
    const { shares: all } = await call(shares);
    return {
      shares: all
        .map((s) => ({ name: s.name, percent: Math.round((s.usedGB / s.quotaGB) * 100), freeGB: s.quotaGB - s.usedGB }))
        .sort((a, b) => b.percent - a.percent),
    };
  },
});
`;

const RESTART = `import { request, call } from 'a-jit';
import { z } from 'zod';
import restart from 'caps/nas/restart';

export default request({
  description: 'Restart the NAS',
  output: z.object({ restarted: z.boolean() }),
  run: async () => call(restart),
});
`;

const QUOTE = `import { request, call } from 'a-jit';
import { z } from 'zod';
import quote from 'caps/finnapi/quote';

export default request({
  description: 'Latest price for one symbol',
  input: z.object({ symbol: z.string() }),
  output: z.object({ symbol: z.string(), price: z.number(), changePercent: z.number() }),
  run: async ({ symbol }) => {
    const q = await call(quote, { symbol });
    return { symbol: q.symbol, price: q.price, changePercent: q.changePercent };
  },
});
`;

const pct = (n: number) => `${n > 0 ? '+' : ''}${n.toFixed(1)}%`;
const failed = (last: any) => last?.error ?? last?.errors;

const SCRIPTS: Script[] = [
  {
    match: /digest|catalyst|morning|market/i,
    steps: [
      () => tool('write_program', { name: 'digest', source: DIGEST }),
      (last) => (failed(last) ? say(`I couldn't write the program: ${failed(last)}`) : tool('run_program', { name: 'digest' })),
      (last) => {
        if (last.error) return say(`The digest failed: ${last.error}`);
        if (last.withheld) return say("It's on your screen, but I'm not allowed to read it, so I can't point out catalysts.");
        const rows = last.output.movers as { symbol: string; changePercent: number; headline: string; source: string }[];
        const up = rows.filter((r) => r.changePercent > 0).length;
        return say(
          `${up} of the ${rows.length} biggest movers are up this morning.\n` +
            rows.map((r) => `  ${r.symbol.padEnd(6)} ${pct(r.changePercent).padStart(6)}  ${r.headline} (${r.source})`).join('\n') +
            `\nThe largest move is ${rows[0]!.symbol}; its headline is the first catalyst to check.`,
        );
      },
    ],
  },
  {
    match: /quote|price/i,
    steps: [
      () => tool('ask', { question: 'Which symbol?', choices: ['NVDA', 'AAPL', 'MSFT', 'TSLA'] }),
      () => tool('write_program', { name: 'quote', source: QUOTE }),
      () => tool('run_program', { name: 'quote', input: { symbol: pendingSymbol } }),
      (last) => (last.output ? say(`${last.output.symbol} is at ${last.output.price} (${pct(last.output.changePercent)} today).`) : say(`That didn't work: ${last.error ?? 'withheld'}`)),
    ],
  },
  {
    match: /full|shares|space|storage|disk/i,
    steps: [
      () => tool('write_program', { name: 'shares', source: SHARES }),
      () => tool('run_program', { name: 'shares' }),
      (last) => {
        if (last.error) return say(`That failed: ${last.error}`);
        if (last.withheld) return say("Your NAS shares are on screen. I can't read them, so I can't say which needs attention.");
        const [top, next] = last.output.shares as { name: string; percent: number; freeGB: number }[];
        return say(`${top!.name} is ${top!.percent}% full, with ${top!.freeGB} GB left. ${next!.name} is next at ${next!.percent}%.`);
      },
    ],
  },
  {
    match: /restart|reboot/i,
    steps: [
      () => tool('write_program', { name: 'restart-nas', source: RESTART }),
      () => tool('run_program', { name: 'restart-nas' }),
      (last) => say(last.error ? `Not restarted: ${last.error}` : 'The NAS restarted.'),
    ],
  },
  {
    match: /show|going on|computer|monitor|watch|health/i,
    steps: [
      () => tool('write_program', { name: 'health', source: HEALTH }),
      (last) =>
        failed(last) ? say(`I couldn't write the program: ${failed(last)}`) : tool('show_view', { program: 'health', title: 'computer and NAS', source: HEALTH_VIEW }),
      (last) => say(last.ok ? "Here's a live view of both. I can't see the numbers myself." : `The view failed: ${failed(last)}`),
    ],
  },
];

let pendingSymbol = 'NVDA';

/** Picks a script by the latest user message and plays it step by step. */
export function scriptedModel(): Model {
  const playing = new Map<string, { script: Script; step: number }>();
  return {
    async complete(agent, messages: Message[]) {
      await new Promise((r) => setTimeout(r, 350));
      const last = messages[messages.length - 1]!;
      if (agent.name === ROUTER) return scriptedRoute(messages);
      if (last.role === 'user') {
        const script = SCRIPTS.find((s) => s.match.test(last.content) && (!s.agent || s.agent.test(agent.name)));
        if (!script) {
          return say('(scripted demo) Try: "morning digest", "show me my computer and NAS", "how full are my shares?", "a quote", or "restart the NAS". Set AJIT_MODEL to use a real model.');
        }
        playing.set(agent.name, { script, step: 0 });
      }
      const state = playing.get(agent.name);
      if (!state) return say('…');
      const result = last.role === 'tool' ? JSON.parse(last.content) : undefined;
      if (result?.answer) pendingSymbol = result.answer;
      const step = state.script.steps[state.step++];
      if (!step) return say('Done.');
      const reply = step(result);
      return { content: reply.content, ...(reply.tool_calls ? { tool_calls: reply.tool_calls } : {}) };
    },
  };
}

/** Routes by shared words between the message and each agent's capabilities; a follow-up stays put. */
function scriptedRoute(messages: Message[]): Reply {
  const system = messages[0]!.content ?? '';
  const user = messages[messages.length - 1]!.content ?? '';
  const last = user.match(/answered last: ([\w-]+)/)?.[1];
  const words = (text: string) => new Set(text.toLowerCase().match(/[a-z]{4,}/g) ?? []);
  const asked = words(user.replace(/^\(.*\)\n/, ''));
  const synonyms: Record<string, string> = { computer: 'machine', load: 'load', forecast: 'weather', price: 'quote', stock: 'stocks', market: 'stocks', headlines: 'news' };
  for (const w of [...asked]) if (synonyms[w]) asked.add(synonyms[w]!);
  let best = { agent: last ?? 'none', score: 0 };
  for (const line of system.split('\n')) {
    const m = line.match(/^- ([\w-]+): (.*)$/);
    if (!m) continue;
    const score = [...words(`${m[1]} ${m[2]}`)].filter((w) => asked.has(w)).length;
    if (score > best.score) best = { agent: m[1]!, score };
  }
  return tool('route', { agent: best.agent });
}
