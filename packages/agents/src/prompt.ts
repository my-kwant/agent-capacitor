import { capabilityRefText, isBuiltIn, type Action, type Agent, type CatalogueEntry, type Rule } from '@ajit/core';
import { DEFAULT_VIEWS, viewModules, type ViewSetup } from './views.ts';

// What an agent is told: how to answer, how to write programs and views, and
// every capability it can reach.

/**
 * How capabilities are listed: `full` gives each one's usage and zod source;
 * `slim` gives only its description and how to run it directly.
 */
export type Listing = 'full' | 'slim';

/** What an agent is told of only where the app offers it. */
export type Extra = 'triggers' | 'declassify';

export async function systemPrompt(agent: Agent, listingStyle: Listing = 'full', views: ViewSetup = DEFAULT_VIEWS, extras: readonly Extra[] = []): Promise<string> {
	const caps = agent.capabilities();
	const ruleOf: RuleOf = (subjectName, action) => agent.ruleFor(subjectName, action);
	const entries = caps.map((cap) => describeCapability(cap, listingStyle, ruleOf));
	if (caps.every(isBuiltIn)) {
		entries.unshift('(no groups yet: ask root to add some)');
	}
	const listing = entries.join('\n\n');
	return `${INSTRUCTIONS(agent.name, views)}${extras.includes('declassify') ? DECLASSIFY : ''}${extras.includes('triggers') ? TRIGGERS : ''}

## Your capabilities
${listing}

Keep replies short.`;
}

/** What the prompt and the shell call each kind of capability, after the wrapper it was made with. */
export const KIND = { one: 'request', many: 'stream', none: 'action' } as const;

/** What the agent may do with a capability or projection: the agent's own answer, so the prompt never disagrees with it. */
type RuleOf = (subjectName: string, action: Action) => Rule;

function describeCapability(cap: CatalogueEntry, listingStyle: Listing, ruleOf: RuleOf): string {
	const { effect, sensitive, external, untrusted, description } = cap.capability;
	const flags: string[] = [KIND[cap.gives]];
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
	const capUsage = usage(cap);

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
	const schemas = cap.schemaSource ? `\n\n${cap.schemaSource}` : '';
	return `### caps/${cap.name} (${flagText})\n${description}${fullNote}\n\`\`\`ts\n${capUsage}${schemas}\n\`\`\`${projections}`;
}

/**
 * A capability's projections: other views of its output, run on the host.
 * Each is marked by whether this agent may read it, which is the point of
 * one that isn't sensitive when its capability is.
 */
function describeProjections(cap: CatalogueEntry, listingStyle: Listing, ruleOf: RuleOf): string {
	const entries = Object.entries(cap.projections);
	if (entries.length === 0) {
		return '';
	}
	const lines = entries.map(([projectionName, projection]) => {
		const rule = ruleOf(capabilityRefText({ cap: cap.name, projection: projectionName }), 'read');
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

/** "nas/telemetry" → "nasTelemetry", so two groups' capabilities never share a name. A built-in goes by its own. */
export function importName(cap: CatalogueEntry): string {
	if (isBuiltIn(cap)) {
		return cap.name.slice(cap.group.length + 1);
	}
	return cap.name.replace(/[/-](\w)/g, (_match, letter: string) => letter.toUpperCase());
}

type ObjectShape = Record<string, { isOptional?: () => boolean }>;

/** The capability's required input fields, or undefined if it takes no input object. */
function requiredFields(cap: CatalogueEntry): string[] | undefined {
	const input = cap.capability.input as { shape?: ObjectShape } | undefined;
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
function usage(cap: CatalogueEntry): string {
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

	const inProgram = {
		one: `const value = await ${callExpression};`,
		many: `from(${callExpression}).pipe(…)`,
		none: `await ${callExpression};`,
	};
	const remarks: string[] = [];
	if (!takesInput) {
		remarks.push('takes no input');
	}
	if (cap.gives === 'none') {
		remarks.push('gives nothing back');
	}
	let useInProgram = inProgram[cap.gives];
	if (remarks.length > 0) {
		useInProgram += `  // ${remarks.join(', ')}`;
	}

	const directRun = `run_program { "name": "caps/${cap.name}"${directInput} }`;
	return `// run directly:\n${directRun}\n// in a program:\nimport ${name} from 'caps/${cap.name}';\n${useInProgram}`;
}

const INSTRUCTIONS = (agentName: string, views: ViewSetup) => `You are "${agentName}", an agent in a-jit. The user is root and talks to you in a terminal-style page.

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

${PROGRAMS}Rules that prevent most type errors:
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

/** What a program is and may import. */
const PROGRAMS = `## Programs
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

/** How to ask for part of what is withheld. */
const DECLASSIFY = `

## Asking for part of private data
When a private capability's output is withheld and your answer needs something from it, reduce it to only that. Write a program that takes the capability's value, calls nothing, and exports its exact \`output\`; then call the declassify tool. The user sees the result and decides whether you get it.
\`\`\`ts
// disk-state: says whether a disk is nearly full, not which or how full
import { z } from 'zod';
import nasDisks from 'caps/nas/disks';

export const output = z.object({ state: z.enum(['fine', 'nearly full']) });
export default async function ({ disks }: z.infer<typeof nasDisks.output>): Promise<z.infer<typeof output>> {
  return { state: disks.some((disk) => disk.usedPercent > 90) ? 'nearly full' : 'fine' };
}
\`\`\`
- It may use the capability's types, but not call it or anything else.
- Give as little as answers the question: an enum, a yes or no, or a rounded number rather than text.
- If it is withheld, don't try again with a different program or input unless the user asks.`;

/** How to keep something going. Both checks in one loop would ask from the second pass on. */
const TRIGGERS = `

## Triggers
To do something later, repeatedly, or when something happens, write two programs and attach them with the attach tool. The trigger says when: it returns an Observable, and each value it gives starts a fresh run of the other program, with the value as its input if it takes one.
\`\`\`ts
// nas-got-hot: gives a value each time it becomes true, not while it stays true
import { distinctUntilChanged, filter, from, map } from 'rxjs';
import nasTelemetry from 'caps/nas/telemetry';

export default () => from(nasTelemetry()).pipe(map(({ tempC }) => tempC > 40), distinctUntilChanged(), filter(Boolean));
\`\`\`
- On a clock, the trigger is \`interval(300_000)\` or \`timer(new Date(…), period)\`, and the other program does the checking. Don't call capabilities from inside an interval.
- A run remembers nothing from the one before. Comparing with earlier values belongs in the trigger, with \`distinctUntilChanged\`, \`pairwise\` or \`scan\`.
- Only attach when the user wants something to keep going. To watch something on screen, use show_view.`;

/** What a view that may call capabilities is told: a button, and a value bound to a control. */
const VIEW_CALLS = `A view can also call your capabilities itself, for buttons and controls. Import one as "caps/<group>/<name>", as in a program, and call it from a handler: it returns a promise. A call that changes something asks the user first, so the promise can take a while, and it rejects if they say no. Never ask for confirmation yourself: confirm(), alert() and prompt() do nothing in a view.
\`\`\`tsx
import { useState } from 'react';
import nasRestart from 'caps/nas/restart';

export default function View({ latest }: ViewProps) {
  const [busy, setBusy] = useState(false);
  async function restart() {
    setBusy(true);
    try { await nasRestart(); } finally { setBusy(false); }
  }
  return <button disabled={busy} onClick={restart}>Restart</button>;
}
\`\`\`
To read a stream capability in a view, use the \`useValue\` hook from "a-jit". Like useState, it returns the value and a setter: \`const [value, setValue, status] = useValue(stream, write)\`. The value is the stream's latest, undefined until the first arrives. \`write\` is optional: a function that takes the new value and calls the capability that changes it. \`setValue(next)\` shows the new value at once and calls \`write(next)\`; if that fails, the stream's value comes back. \`status\` is "idle", "pending" while a write is going, or "error". Never loop over a stream in a view. For the type of what a capability gives, use the global \`ValueOf<typeof x>\`; "zod" can't be imported in a view.
\`\`\`tsx
import { useValue } from 'a-jit';
import hostTelemetry from 'caps/host/telemetry';
import fanSpeed from 'caps/host/fan-speed';
import setFanSpeed from 'caps/host/set-fan-speed';

const [host] = useValue(hostTelemetry); // read only
const [fan, setFan, status] = useValue(fanSpeed, (next) => setFanSpeed({ rpm: next.rpm }));
// <input type="range" value={fan?.rpm ?? 0} disabled={status === 'pending'} onChange={(e) => setFan({ rpm: Number(e.target.value) })} />
\`\`\``;

/**
 * What a view may import and how to style it. With the default setup this is
 * the one paragraph every eval before 2026-12-13 measured.
 */
function viewRules(views: ViewSetup): string {
	const modules = viewModules(views);
	const imports =
		modules.length === 0
			? `Import only from "react" (hooks such as useState, useMemo, useEffect)${views.calls === 'none' ? '' : ', and what is named below'}; JSX needs no import.`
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
	if (views.calls === 'capabilities') {
		rules.push(VIEW_CALLS);
	}
	return rules.join('\n');
}
