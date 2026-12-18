import { viewModules, type ViewSetup } from './view-compile.ts';

// What every agent is told about writing programs and views, whatever carries
// it there. A binding adds its own opening, and the listing of capabilities.
// Each example here was tuned by the authoring eval: run it before and after a
// change.

/** What a program is and may import. */
export const PROGRAMS_GUIDE = `## Programs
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

/** Follows `PROGRAMS_GUIDE`. "Below" is the listing, which a binding puts after its guide. */
export const PROGRAM_RULES = `Rules that prevent most type errors:
- Call capabilities exactly as shown under each one below. One with no input is called with no argument: \`hostTelemetry()\`.
- To check a program's input when it runs, also export it as zod and destructure the parameter: \`export const input = z.object({ symbols: z.array(z.string()) });\` then \`export default async function ({ symbols }: z.infer<typeof input>)\`.
- Never retype a capability's schema. Reuse it: \`z.infer<typeof x.output>\`, \`z.array(x.output)\`, \`x.output.shape.field\`.
- Never write a program that only forwards one capability: run it, or give show_view \`"caps/<group>/<name>"\`.
- write_program must succeed before you run or show that program.`;

/** What a view is, what it may import and how to style it. */
export function viewsGuide(views: ViewSetup): string {
	return `## Views
A view is TSX with a default-exported React component, typechecked against what its program or capability gives. Always type its props as \`ViewProps\`, a global type already declared for you from the real output type: { values, latest, status, error } are every value so far, the latest one (undefined until the first), and "loading" | "open" | "done" | "error".
\`\`\`tsx
export default function View({ latest, values }: ViewProps) {
  if (!latest) return <div>loading…</div>;
  return <div>{/* use latest's real fields; the typecheck tells you if one is wrong */}</div>;
}
\`\`\`
${viewRules(views)}`;
}

/** How to ask for part of what is withheld. Told where `declassify` is offered. */
export const DECLASSIFY_GUIDE = `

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
export const TRIGGERS_GUIDE = `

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

/** What a view may import and how to style it. */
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
