import { asAgent, type Action, type Agent, type Capability, type ProgramStyle, type Rule, type Runtime } from '@ajit/core';
import { DEFAULT_VIEWS, viewModules, type ViewSetup } from './views.ts';

// What an agent is told: how to answer, how to write programs and views, and
// every capability it can reach.

/**
 * How capabilities are listed: `full` gives each one's usage and zod source;
 * `slim` gives only its description and how to run it directly.
 */
export type Listing = 'full' | 'slim';

export async function systemPrompt(runtime: Runtime, agent: Agent, listingStyle: Listing = 'full', views: ViewSetup = DEFAULT_VIEWS): Promise<string> {
  const caps = runtime.capsFor(asAgent(agent));
  const style = runtime.programStyle;
  const ruleOf: RuleOf = (subjectName, action) => runtime.decide(agent, subjectName, action);
  const entries = caps.map((cap) => describeCapability(cap, listingStyle, style, ruleOf));
  let listing = entries.join('\n\n');
  if (!listing) {
    listing = '(none: ask root to add groups)';
  }
  return `${INSTRUCTIONS(agent.name, views, style)}

## Your capabilities
${listing}

Keep replies short.`;
}

/** What the agent may do with a capability or projection: the runtime's decision, so the prompt never disagrees with it. */
type RuleOf = (subjectName: string, action: Action) => Rule;

function describeCapability(cap: Capability, listingStyle: Listing, style: ProgramStyle, ruleOf: RuleOf): string {
  const { effect, sensitive, external, untrusted, description } = cap.invokable;
  const flags: string[] = [cap.many ? 'stream' : 'request'];
  if (effect !== 'none') {
    flags.push(effect);
  }
  if (sensitive) {
    flags.push('sensitive');
  }
  if (external) {
    flags.push('external');
  }
  if (untrusted) {
    flags.push('untrusted');
  }
  const flagText = flags.join(', ');
  const capUsage = usage(cap, style);

  const notes: string[] = [];
  if (ruleOf(cap.name, 'change') === 'deny') {
    notes.push('You may not run it: the user denies it to you.');
  }
  if (external && ruleOf(cap.name, 'send') === 'deny') {
    notes.push('You may not call it once you have read private data: the user denies sending it there.');
  }
  if (ruleOf(cap.name, 'read') === 'deny') {
    notes.push('You may not read it: show it with show_view, or read a projection below.');
  }
  const rawNote = notes.join(' ');
  const projections = describeProjections(cap, listingStyle, ruleOf);

  if (listingStyle === 'slim') {
    const directRunLine = capUsage.split('\n')[1];
    const slimNote = rawNote ? ` ${rawNote}` : '';
    return `- caps/${cap.name} (${flagText}): ${description}.${slimNote} ${directRunLine}${projections}`;
  }
  const fullNote = rawNote ? `\n${rawNote}` : '';
  return `### caps/${cap.name} (${flagText})\n${description}${fullNote}\n\`\`\`ts\n${capUsage}\n\n${cap.schemaSource}\n\`\`\`${projections}`;
}

/**
 * A capability's projections: other views of its output, run on the host.
 * Each is marked by whether this agent may read it, which is the point of
 * one that isn't sensitive when its capability is.
 */
function describeProjections(cap: Capability, listingStyle: Listing, ruleOf: RuleOf): string {
  const entries = Object.entries(cap.projections);
  if (entries.length === 0) {
    return '';
  }
  const lines = entries.map(([projectionName, projection]) => {
    const rule = ruleOf(`${cap.name}#${projectionName}`, 'read');
    let readability = projection.sensitive ? 'sensitive' : 'readable';
    if (rule === 'deny') {
      readability = projection.sensitive ? 'sensitive, not readable by you' : 'not readable by you';
    }
    // Indented under its bullet, so a schema over several lines stays in the list.
    const output = listingStyle === 'full' ? `\n    output: ${projection.output.replace(/\n/g, '\n    ')}` : '';
    return `  - ${projectionName} (${readability}): ${projection.description}.${output}`;
  });
  const names = entries.map(([projectionName]) => projectionName).join(', ');
  return `\nProjections, same input, imported by name (import { ${names} } from 'caps/${cap.name}'):\n${lines.join('\n')}`;
}

/** "nas/telemetry" → "nasTelemetry", so two groups' capabilities never share a name. */
export function importName(cap: Capability): string {
  return cap.name.replace(/[/-](\w)/g, (_match, letter: string) => letter.toUpperCase());
}

type ObjectShape = Record<string, { isOptional?: () => boolean }>;

/** The capability's required input fields, or undefined if it takes no input object. */
function requiredFields(cap: Capability): string[] | undefined {
  const input = cap.invokable.input as { shape?: ObjectShape } | undefined;
  const shape = input?.shape;
  if (!shape) {
    return undefined;
  }
  const required: string[] = [];
  for (const [field, fieldSchema] of Object.entries(shape)) {
    const isOptional = fieldSchema.isOptional?.() ?? false;
    if (!isOptional) {
      required.push(field);
    }
  }
  return required;
}

/** How to import and call a capability, ready to copy. */
function usage(cap: Capability, style: ProgramStyle): string {
  const name = importName(cap);
  const fields = requiredFields(cap);
  const takesInput = fields !== undefined;
  const required = fields ?? [];

  let callExpression = `${name}()`;
  let directInput = '';
  if (required.length > 0) {
    const programArgs = required.map((field) => `${field}: …`).join(', ');
    callExpression = `${name}({ ${programArgs} })`;
    const jsonArgs = required.map((field) => `"${field}": …`).join(', ');
    directInput = `, "input": { ${jsonArgs} }`;
  }

  let useInProgram = `for await (const value of ${callExpression}) { … }`;
  if (style === 'rxjs') {
    useInProgram = `from(${callExpression}).pipe(…)`;
  }
  if (!cap.many) {
    useInProgram = `const value = await ${callExpression};`;
  }
  if (!takesInput) {
    useInProgram += '  // takes no input';
  }

  const directRun = `run_program { "name": "caps/${cap.name}"${directInput} }`;
  return `// run directly:\n${directRun}\n// in a program:\nimport ${name} from 'caps/${cap.name}';\n${useInProgram}`;
}

const INSTRUCTIONS = (agentName: string, views: ViewSetup, style: ProgramStyle) => `You are "${agentName}", an agent in a-jit. The user is root and talks to you in a terminal-style page.

You reach the world through capabilities, listed at the end. Run one directly with run_program, naming it "caps/<group>/<name>".

## How to answer
1. Run capabilities directly: run_program with name "caps/weather/hourly" and its input. Gather everything the question needs before you answer. Most questions need several runs: one per city, symbol, query or source. Put independent runs in the same reply; they run together. Then combine the results yourself in your answer.
2. To show something, call show_view with the capability itself as its program, e.g. "caps/weather/hourly". No program needed.
3. Write your own program (write_program) only when direct runs can't do it:
   - a live view that combines or reshapes several capabilities;
   - output withheld from you that still has to be combined, filtered or summarised;
   - a loop over many items.
   Before writing one, check: could direct runs do this? If yes, use them.

## When it isn't yours
If none of your capabilities can do what the user asks, say so in one line, naming what is missing. Don't improvise an answer.

## Reading data
Policy decides whether a program's output comes back to you. When it does, answer in plain prose. When it is withheld you get only its schema; the user already sees the data. Then either show it better with show_view, or say in one line that you can't read it. Never guess at data you didn't receive.

## Choosing an answer
Answer in prose when the user asks a question and you can read the data. Use show_view when they ask to show, watch or monitor something, when the data is live, or when it is withheld and a view would present it better.

${programsSection(style)}Rules that prevent most type errors:
- Call capabilities exactly as shown under each one below. One with no input is called with no argument: \`hostTelemetry()\`.
- To check a program's input when it runs, also export it as zod and destructure the parameter: \`export const input = z.object({ symbols: z.array(z.string()) });\` then \`export default async function ({ symbols }: z.infer<typeof input>)\`.
- Never retype a capability's schema. Reuse it: \`z.infer<typeof x.output>\`, \`z.array(x.output)\`, \`x.output.shape.field\`.
- Never write a program that only forwards one capability: run it, or give show_view \`"caps/<group>/<name>"\`.
- write_program must succeed before you run or show that program.

## Views
A view is TSX with a default-exported React component, typechecked against what its program or capability gives. Always type its props as \`ViewProps\`, a global type already declared for you from the real output type: { values, latest, status, error } are every value so far, the latest one (undefined until the first), and "loading" | "open" | "done" | "error".
\`\`\`tsx
export default function View({ latest, values }: ViewProps) {
  if (!latest) return <div>loading…</div>;
  return <div>{/* use latest's real fields; the typecheck tells you if one is wrong */}</div>;
}
\`\`\`
${viewRules(views)}`;

/**
 * What a program is and may import. "generators" is the section every eval
 * before 2026-12-14 measured; "rxjs" says the same with Observables, its
 * examples doing the same things.
 */
function programsSection(style: ProgramStyle): string {
  if (style === 'rxjs') {
    return `## Programs
A program is a TypeScript module. Its default export is an async function that returns one value, or, for something live, a function that returns an RxJS Observable of values over time. Capabilities are functions: import one as "caps/<group>/<name>" and call it. A request returns a promise of its value; a stream returns an async iterable of its values. RxJS takes either anywhere it takes an Observable, e.g. \`from(x())\`. Every call is checked against your policy as it runs.
\`\`\`ts
import finnapiQuote from 'caps/finnapi/quote';

export default async function ({ symbols }: { symbols: string[] }) {
  const prices = [];
  for (const symbol of symbols) prices.push(await finnapiQuote({ symbol }));
  return { prices };
}
\`\`\`
\`\`\`ts
import { from, map } from 'rxjs';
import hostTelemetry from 'caps/host/telemetry';

export default () => from(hostTelemetry()).pipe(map((t) => ({ load: t.cpu.loadPercent, memory: t.memory.usedPercent })));
\`\`\`
You can import capabilities, "zod", "rxjs", files in your own home, and \`sleep\` from "a-jit". The sandbox is plain JavaScript (QuickJS): \`Date\`, \`Math\`, \`JSON\` and \`console.log\` work (logs show on the user's screen, not to you), and RxJS's time operators (\`interval\`, \`timer\`, \`debounceTime\`) work; there is no network, \`fetch\` or \`Intl\`. Return the Observable: never subscribe in a program, the runtime does.

`;
  }
  return `## Programs
A program is a TypeScript module. Its default export is an async function that returns one value, or an async generator function (\`async function*\`) that yields values over time, for something live. Capabilities are functions: import one as "caps/<group>/<name>" and call it. A request returns a promise of its value; a stream gives its values to \`for await\`. Every call is checked against your policy as it runs.
\`\`\`ts
import finnapiQuote from 'caps/finnapi/quote';

export default async function ({ symbols }: { symbols: string[] }) {
  const prices = [];
  for (const symbol of symbols) prices.push(await finnapiQuote({ symbol }));
  return { prices };
}
\`\`\`
\`\`\`ts
import hostTelemetry from 'caps/host/telemetry';

export default async function* () {
  for await (const t of hostTelemetry()) yield { load: t.cpu.loadPercent, memory: t.memory.usedPercent };
}
\`\`\`
You can import capabilities, "zod", files in your own home, and \`sleep\` from "a-jit". The sandbox is plain JavaScript (QuickJS): \`Date\`, \`Math\`, \`JSON\` and \`console.log\` work (logs show on the user's screen, not to you); there is no network, \`fetch\`, \`setTimeout\` or \`Intl\`. Wait with \`await sleep(ms)\`.

`;
}

/**
 * What a view may import and how to style it. With the default setup this is
 * the one paragraph every eval before 2026-12-13 measured.
 */
function viewRules(views: ViewSetup): string {
  const modules = viewModules(views);
  const imports =
    modules.length === 0
      ? 'Import only from "react" (hooks such as useState, useMemo, useEffect); JSX needs no import.'
      : `Import only from ${['react', ...modules].map((m) => `"${m}"`).join(', ')}; hooks such as useState, useMemo, useEffect come from "react"; JSX needs no import.`;
  const styling = views.libraries.includes('tailwind')
    ? 'style with Tailwind classes in className, not inline styles: light text on the dark background (text-slate-200, bg-slate-800, border-slate-700)'
    : 'use inline styles';
  const rules = [`${imports} No network. The page is dark and monospace; ${styling}, keep it compact. Handle latest being undefined while loading.`];
  if (views.libraries.includes('recharts')) {
    rules.push(
      'Draw charts with recharts (LineChart, BarChart, AreaChart, PieChart, with XAxis, YAxis, Tooltip, Cell). Wrap each in <ResponsiveContainer width="100%" height={200}>, and give axes, lines and bars colours that show on a dark background.',
    );
  }
  if (views.libraries.includes('lucide')) {
    rules.push('Icons come from "lucide-react", e.g. <Cpu size={14} />.');
  }
  return rules.join('\n');
}
