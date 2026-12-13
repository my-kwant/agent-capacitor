import { ROUTER, type Message, type Model, type Reply } from '@ajit/agents';

// Stands in for a model, so the product can be seen and tested without one.
// Each script is a list of steps; a step sees the last tool result.

/** One step of a script: given the last tool result, what the model replies. */
type Step = (toolResult: any) => Reply;
type Script = { match: RegExp; steps: Step[] };

let toolCallCount = 0;

function tool(name: string, args: unknown): Reply {
  toolCallCount += 1;
  return { content: null, tool_calls: [{ id: `call_${toolCallCount}`, name, arguments: JSON.stringify(args) }] };
}

function say(content: string): Reply {
  return { content };
}

const DIGEST = `import braveWebSearch from 'caps/brave/web-search';
import finnhubMovers from 'caps/finnhub/movers';

/** This morning's biggest movers and the headline behind each. */
export default async function () {
  const { movers } = await finnhubMovers({ count: 5 });
  const rows = [];
  for (const mover of movers) {
    const { results } = await braveWebSearch({ query: mover.symbol, count: 3 });
    const topStory = results[0];
    let source = '';
    if (topStory) {
      source = topStory.url.replace(/^https?:\\/\\/(www\\.)?/, '').split('/')[0]!;
    }
    rows.push({ ...mover, headline: topStory?.title ?? '', source });
  }
  return { movers: rows };
}
`;

const HEALTH = `import hostTelemetry from 'caps/host/telemetry';
import nasTelemetry from 'caps/nas/telemetry';

/** The NAS's current reading: the first value of its stream. */
async function readNas() {
  for await (const reading of nasTelemetry()) {
    return reading;
  }
  throw new Error('The NAS gave no reading.');
}

/** This computer and the NAS, every two seconds. */
export default async function* () {
  for await (const host of hostTelemetry({ pollIntervalMs: 2000 })) {
    const nas = await readNas();
    yield {
      host: {
        name: host.os.hostName,
        cpu: host.cpu.loadPercent,
        memory: host.memory.usedPercent,
        memoryGiB: \`\${host.memory.usedGiB} / \${host.memory.totalGiB} GiB\`,
      },
      nas: { cpu: nas.cpuPercent, memory: nas.memoryPercent, tempC: nas.tempC },
    };
  }
}
`;

const HEALTH_VIEW = `
const Bar = ({ label, value, warn = 80, suffix = '%' }: { label: string; value: number; warn?: number; suffix?: string }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', margin: '3px 0' }}>
    <span style={{ width: '64px', color: '#7d8a93' }}>{label}</span>
    <div style={{ flex: 1, height: '8px', background: '#1d2328', borderRadius: '2px' }}>
      <div style={{ width: Math.min(100, value) + '%', height: '100%', borderRadius: '2px', background: value > warn ? '#e5534b' : '#57ab5a', transition: 'width .4s' }} />
    </div>
    <span style={{ width: '56px', textAlign: 'right' }}>{Math.round(value)}{suffix}</span>
  </div>
);

const Spark = ({ points }: { points: number[] }) => {
  if (points.length < 2) return null;
  const d = points.map((p, i) => \`\${(i / (points.length - 1)) * 200},\${30 - (p / 100) * 30}\`).join(' ');
  return <svg width="200" height="30" style={{ display: 'block', marginTop: '4px' }}><polyline points={d} fill="none" stroke="#6cb6ff" stroke-width="1.5" /></svg>;
};

export default function Health({ values, latest, status, error }: ViewProps) {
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

const SHARES = `import nasShares from 'caps/nas/shares';

/** NAS shares, fullest first. */
export default async function () {
  const { shares } = await nasShares();
  const withUsage = shares.map((share) => ({
    name: share.name,
    percent: Math.round((share.usedGB / share.quotaGB) * 100),
    freeGB: share.quotaGB - share.usedGB,
  }));
  withUsage.sort((a, b) => b.percent - a.percent);
  return { shares: withUsage };
}
`;

const QUOTE = `import { z } from 'zod';
import finnhubQuote from 'caps/finnhub/quote';

export const input = z.object({ symbol: z.string() });

/** Latest price for one symbol. */
export default async function ({ symbol }: z.infer<typeof input>) {
  const quote = await finnhubQuote({ symbol });
  return { symbol: quote.symbol, price: quote.price, changePercent: quote.changePercent };
}
`;

/** "+1.2%", "-0.4%". */
function percent(value: number): string {
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(1)}%`;
}

/** The error a tool result carries, if it failed. */
function failure(result: any): string | undefined {
  return result?.error ?? result?.errors;
}

type MoverRow = { symbol: string; changePercent: number; headline: string; source: string };
type ShareRow = { name: string; percent: number; freeGB: number };

function answerDigest(result: any): Reply {
  if (result.error) {
    return say(`The digest failed: ${result.error}`);
  }
  if (result.withheld) {
    return say("It's on your screen, but I'm not allowed to read it, so I can't point out catalysts.");
  }
  const rows = result.output.movers as MoverRow[];
  const risingCount = rows.filter((row) => row.changePercent > 0).length;
  const lines = rows.map((row) => {
    return `  ${row.symbol.padEnd(6)} ${percent(row.changePercent).padStart(6)}  ${row.headline} (${row.source})`;
  });
  return say(
    `${risingCount} of the ${rows.length} biggest movers are up this morning.\n` +
      lines.join('\n') +
      `\nThe largest move is ${rows[0]!.symbol}; its headline is the first catalyst to check.`,
  );
}

function answerQuote(result: any): Reply {
  if (!result.output) {
    return say(`That didn't work: ${result.error ?? 'withheld'}`);
  }
  const { symbol, price, changePercent } = result.output;
  return say(`${symbol} is at ${price} (${percent(changePercent)} today).`);
}

function answerShares(result: any): Reply {
  if (result.error) {
    return say(`That failed: ${result.error}`);
  }
  if (result.withheld) {
    return say("Your NAS shares are on screen. I can't read them, so I can't say which needs attention.");
  }
  const [fullest, next] = result.output.shares as ShareRow[];
  return say(`${fullest!.name} is ${fullest!.percent}% full, with ${fullest!.freeGB} GB left. ${next!.name} is next at ${next!.percent}%.`);
}

/** The symbol the user picked when asked; the quote script runs with it. */
let pendingSymbol = 'NVDA';

const SCRIPTS: Script[] = [
  {
    match: /digest|catalyst|morning|market/i,
    steps: [
      () => tool('write_program', { name: 'digest', source: DIGEST }),
      (result) => {
        if (failure(result)) {
          return say(`I couldn't write the program: ${failure(result)}`);
        }
        return tool('run_program', { name: 'digest' });
      },
      answerDigest,
    ],
  },
  {
    match: /quote|price/i,
    steps: [
      () => tool('ask', { question: 'Which symbol?', choices: ['NVDA', 'AAPL', 'MSFT', 'TSLA'] }),
      () => tool('write_program', { name: 'quote', source: QUOTE }),
      () => tool('run_program', { name: 'quote', input: { symbol: pendingSymbol } }),
      answerQuote,
    ],
  },
  {
    match: /full|shares|space|storage|disk/i,
    steps: [
      () => tool('write_program', { name: 'shares', source: SHARES }),
      () => tool('run_program', { name: 'shares' }),
      answerShares,
    ],
  },
  {
    // Run directly: a program that only forwards one capability isn't worth writing.
    match: /restart|reboot/i,
    steps: [
      () => tool('run_program', { name: 'caps/nas/restart' }),
      (result) => {
        if (result.error) {
          return say(`Not restarted: ${result.error}`);
        }
        return say('The NAS restarted.');
      },
    ],
  },
  {
    match: /show|going on|computer|monitor|watch|health/i,
    steps: [
      () => tool('write_program', { name: 'health', source: HEALTH }),
      (result) => {
        if (failure(result)) {
          return say(`I couldn't write the program: ${failure(result)}`);
        }
        return tool('show_view', { program: 'health', title: 'computer and NAS', source: HEALTH_VIEW });
      },
      (result) => {
        if (result.ok) {
          return say("Here's a live view of both. I can't see the numbers myself.");
        }
        return say(`The view failed: ${failure(result)}`);
      },
    ],
  },
];

const HELP_TEXT =
  '(scripted demo) Try: "morning digest", "show me my computer and NAS", "how full are my shares?", "a quote", or "restart the NAS". Set AJIT_MODEL to use a real model.';

/** Picks a script by the latest user message and plays it step by step. */
export function scriptedModel(): Model {
  const playing = new Map<string, { script: Script; nextStep: number }>();
  return {
    async complete(agent, messages: Message[]) {
      await new Promise((resolve) => setTimeout(resolve, 350));
      if (agent.name === ROUTER) {
        return scriptedRoute(messages);
      }

      const lastMessage = messages[messages.length - 1]!;
      if (lastMessage.role === 'user') {
        const script = SCRIPTS.find((candidate) => candidate.match.test(lastMessage.content));
        if (!script) {
          return say(HELP_TEXT);
        }
        playing.set(agent.name, { script, nextStep: 0 });
      }

      const state = playing.get(agent.name);
      if (!state) {
        return say('…');
      }

      let toolResult: any;
      if (lastMessage.role === 'tool') {
        toolResult = JSON.parse(lastMessage.content);
      }
      if (toolResult?.answer) {
        pendingSymbol = toolResult.answer;
      }

      const step = state.script.steps[state.nextStep];
      state.nextStep += 1;
      if (!step) {
        return say('Done.');
      }
      return step(toolResult);
    },
  };
}

const SYNONYMS: Record<string, string> = {
  computer: 'machine',
  load: 'load',
  forecast: 'weather',
  price: 'quote',
  stock: 'stocks',
  market: 'stocks',
  headlines: 'news',
};

/** Words of four letters or more, lowercased. */
function words(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[a-z]{4,}/g) ?? []);
}

/** Routes by shared words between the message and each agent's capabilities; a follow-up stays put. */
function scriptedRoute(messages: Message[]): Reply {
  const systemPrompt = messages[0]!.content ?? '';
  const userMessage = messages[messages.length - 1]!.content ?? '';
  const lastAgent = userMessage.match(/answered last: ([\w-]+)/)?.[1];

  // The router's note about who answered last is in parentheses on the first line.
  const askedWords = words(userMessage.replace(/^\(.*\)\n/, ''));
  for (const word of [...askedWords]) {
    const synonym = SYNONYMS[word];
    if (synonym) {
      askedWords.add(synonym);
    }
  }

  let bestAgent = lastAgent ?? 'none';
  let bestScore = 0;
  for (const line of systemPrompt.split('\n')) {
    const agentLine = line.match(/^- ([\w-]+): (.*)$/);
    if (!agentLine) {
      continue;
    }
    const [, agentName, capabilities] = agentLine;
    const agentWords = words(`${agentName} ${capabilities}`);
    const score = [...agentWords].filter((word) => askedWords.has(word)).length;
    if (score > bestScore) {
      bestAgent = agentName!;
      bestScore = score;
    }
  }
  return tool('route', { agent: bestAgent });
}
