import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PROGRAM_NAME, CAPS_DIR, checkView, saveProgram } from './programs.ts';
import type { Capability } from './registry.ts';
import type { Agent, Session } from './session.ts';
import { compileView } from './views.ts';

// One agent's conversation: a model, four tools, and a prompt that says what
// it can reach. Its output can only reach it through run_program.

/**
 * `raw` is the provider's own tool call, kept untouched and sent back as it
 * came: providers attach fields a-jit doesn't know (Gemini's thought_signature).
 */
export type ToolCall = { id: string; name: string; arguments: string; raw?: unknown };
export type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export type Reply = { content: string | null; tool_calls?: ToolCall[] };
export type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> };
/** Per-call settings, for small side requests such as routing. Agents' own turns use the defaults. */
export type CallOptions = { reasoning?: 'none' | 'low' | 'medium' | 'high'; maxTokens?: number; temperature?: number };
export type Model = { complete(agent: Agent, messages: Message[], tools: ToolSpec[], options?: CallOptions): Promise<Reply> };

const MAX_STEPS = 16;

/** What run_program and show_view take: a program's name, or a capability as "caps/<group>/<name>". */
const TARGET = /^(caps\/[\w-]+\/[\w-]+|[a-z][a-z0-9-]{0,40})$/;
const label = (target: string) => (target.startsWith('caps/') ? target : `~/${target}.ts`);

export const TOOLS: ToolSpec[] = [
  {
    name: 'write_program',
    description: 'Save a program in your home and typecheck it. Returns ok, or the type errors to fix.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Lowercase letters, digits and "-". Reusing a name replaces it.' },
        source: { type: 'string', description: 'The whole TypeScript file.' },
      },
      required: ['name', 'source'],
    },
  },
  {
    name: 'run_program',
    description:
'Run a capability directly, as "caps/<group>/<name>", or one of your programs. Call it several times in one reply to gather data for several inputs or sources; the runs happen together. The user always sees the output. You get it only if your policy lets you read it; otherwise you get its schema. A stream is collected for a few seconds.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'A program name, or a capability such as "caps/nas/telemetry".' },
        input: { description: 'Matches its input schema. Omit if it has none.' },
      },
      required: ['name'],
    },
  },
  {
    name: 'show_view',
    description:
      'Show the user a live view: a Preact component fed by one of your programs, or by a capability directly. It runs until that ends. You never see what it shows.',
    parameters: {
      type: 'object',
      properties: {
        program: { type: 'string', description: 'A program name, or a capability such as "caps/nas/telemetry".' },
        input: {},
        title: { type: 'string' },
        source: { type: 'string', description: 'TSX with a default-exported component.' },
      },
      required: ['program', 'title', 'source'],
    },
  },
  {
    name: 'ask',
    description: 'Ask the user a question. Give choices for a multiple-choice question, or none for a free answer. Use only when you must.',
    parameters: {
      type: 'object',
      properties: { question: { type: 'string' }, choices: { type: 'array', items: { type: 'string' } } },
      required: ['question'],
    },
  },
];

/**
 * How capabilities are listed: `full` gives each one's usage and zod source;
 * `slim` gives only its description and how to run it directly.
 */
export type Listing = 'full' | 'slim';

export async function systemPrompt(session: Session, agent: Agent, listingStyle: Listing = 'full'): Promise<string> {
  const caps = session.capsFor(agent.name);
  const listing = caps
    .map((cap) => {
      const { type, effect, sensitive, external, description } = cap.invokable;
      const flags = [type, effect !== 'none' ? effect : '', sensitive ? 'sensitive' : '', external ? 'external' : ''].filter(Boolean).join(', ');
      if (listingStyle === 'slim') return `- caps/${cap.name} (${flags}): ${description}. ${usage(cap).split('\n')[1]}`;
      return `### caps/${cap.name} (${flags})\n${description}\n\`\`\`ts\n${usage(cap)}\n\n${cap.schemaSource}\n\`\`\``;
    })
    .join('\n\n');

  return `You are "${agent.name}", an agent in a-jit. The user is root and talks to you in a terminal-style page.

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

## Programs
A program uses the same contract as a capability: request (one value), stream (values over time) or event. Import capabilities as "caps/<group>/<name>". \`call(x, input)\` gives the first value of anything; \`values(x, input)\` iterates every value. Only "a-jit", "zod" and caps can be imported. The sandbox is plain JavaScript (QuickJS): \`Date\`, \`Math\`, \`JSON\` and \`console.log\` work (logs show on the user's screen, not to you); there is no network, \`fetch\`, \`setTimeout\` or \`Intl\`. Wait with \`await sleep(ms)\` from "a-jit".
\`\`\`ts
import { request, call } from 'a-jit';
import { z } from 'zod';
import finnapiQuote from 'caps/finnapi/quote';

export default request({
  input: z.object({ symbols: z.array(z.string()) }),
  run: async ({ symbols }) => {
    const prices = [];
    for (const symbol of symbols) prices.push(await call(finnapiQuote, { symbol }));
    return { prices };
  },
});
\`\`\`
For a live program use \`stream\` and \`run: async function* () { for await (const v of values(x)) yield ... }\`.

Rules that prevent most type errors:
- \`description\` and \`output\` are optional. Without \`output\`, a program gives whatever \`run\` returns, typed from your code. Leave \`input\` out entirely when the program takes none.
- Import and call capabilities exactly as shown under each one below. Something with no input is called with no argument: \`call(x)\`, \`values(x)\`.
- Never retype a capability's schema. Reuse it: \`x.output\`, \`z.array(x.output)\`, \`x.output.extend({ … })\`, \`x.output.shape.field\`.
- Never write a program that only forwards one capability: run it, or give show_view \`"caps/<group>/<name>"\`.
- write_program must succeed before you run or show that program.

## Views
A view is TSX with a default-exported Preact component, typechecked against what its program or capability gives. Always type its props as \`ViewProps\`, a global type already declared for you from the real output type: { values, latest, status, error } are every value so far, the latest one (undefined until the first), and "loading" | "open" | "done" | "error".
\`\`\`tsx
export default function View({ latest, values }: ViewProps) {
  if (!latest) return <div>loading…</div>;
  return <div>{/* use latest's real fields; the typecheck tells you if one is wrong */}</div>;
}
\`\`\`
Import only "preact" and "preact/hooks", and don't import h: JSX works without it. No network. The page is dark and monospace; use inline styles, keep it compact. This is Preact 11: numeric style values get no unit, so write \`height: '8px'\`, not \`height: 8\`. Handle latest being undefined while loading.

## Your capabilities
${listing || '(none: ask root to add groups)'}

Keep replies short.`;
}

/** "nas/telemetry" → "nasTelemetry", so two groups' capabilities never share a name. */
export const importName = (cap: Capability) => cap.name.replace(/[/-](\w)/g, (_, c: string) => c.toUpperCase());

/** How to import and call a capability, ready to copy. */
function usage(cap: Capability): string {
  const name = importName(cap);
  const shape = (cap.invokable.input as { shape?: Record<string, { isOptional?: () => boolean }> } | undefined)?.shape;
  const fields = shape ? Object.entries(shape).filter(([, s]) => !s.isOptional?.()).map(([k]) => `${k}: …`) : [];
  const arg = fields.length ? `, { ${fields.join(', ')} }` : '';
  const use = cap.invokable.type === 'request' ? `const value = await call(${name}${arg});` : `for await (const value of values(${name}${arg})) { … }`;
  const direct = `run_program { "name": "caps/${cap.name}"${fields.length ? `, "input": { ${fields.map((f) => `"${f.split(':')[0]}": …`).join(', ')} }` : ''} }`;
  return `// run directly:\n${direct}\n// in a program:\nimport ${name} from 'caps/${cap.name}';\n${use}${shape ? '' : '  // takes no input'}`;
}

/** Runs one user message through the agent until it answers in text. */
export async function converse(session: Session, model: Model, agent: Agent, history: Message[], text: string) {
  history[0] = { role: 'system', content: await systemPrompt(session, agent) };
  history.push({ role: 'user', content: text });
  session.emit({ kind: 'busy', who: agent.name, busy: true });
  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const reply = await model.complete(agent, history, TOOLS);
      history.push({ role: 'assistant', content: reply.content, ...(reply.tool_calls?.length ? { tool_calls: reply.tool_calls } : {}) });
      if (reply.content?.trim()) session.say(agent.name, reply.content.trim());
      if (!reply.tool_calls?.length) return;
      // Calls in one reply run together, like independent tool calls anywhere.
      const results = await Promise.all(reply.tool_calls.map((call) => runTool(session, agent, call)));
      reply.tool_calls.forEach((call, i) => history.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(results[i]) }));
    }
    session.say('system', `${agent.name} stopped after ${MAX_STEPS} steps.`);
  } catch (err) {
    session.say('system', `${agent.name} failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    session.emit({ kind: 'busy', who: agent.name, busy: false });
  }
}

async function runTool(session: Session, agent: Agent, call: ToolCall): Promise<unknown> {
  let args: Record<string, any>;
  try {
    args = call.arguments.trim() ? JSON.parse(call.arguments) : {};
  } catch {
    return { error: 'Arguments are not valid JSON.' };
  }
  const note = (text: string, detail?: string) => session.emit({ kind: 'note', who: agent.name, text, ...(detail ? { detail } : {}) });

  try {
    switch (call.name) {
      case 'write_program': {
        if (!PROGRAM_NAME.test(args.name ?? '')) return { error: 'Invalid name: use lowercase letters, digits and "-".' };
        const result = await saveProgram(agent.name, agent.groups, args.name, String(args.source ?? ''));
        note(result.ok ? `wrote ~/${args.name}.ts` : `~/${args.name}.ts has type errors`, result.ok ? String(args.source) : result.errors);
        return result;
      }

      case 'run_program': {
        const name = String(args.name ?? '');
        if (!TARGET.test(name)) return { error: 'Invalid name: give a program name or "caps/<group>/<name>".' };
        return await runTarget(session, agent, name, args.input, note);
      }

      case 'show_view': {
        const program = String(args.program ?? '');
        if (!TARGET.test(program)) return { error: 'Invalid program: give a program name or "caps/<group>/<name>".' };
        const source = String(args.source ?? '');
        const checked = await checkView(agent.name, agent.groups, program, source);
        if (!checked.ok) {
          note('view has type errors', checked.errors);
          return checked;
        }
        const compiled = await compileView(source);
        if (!compiled.ok) {
          note('view failed to compile', compiled.errors);
          return compiled;
        }
        const id = session.startView(agent.name, agent.name, program, args.input, String(args.title ?? program), compiled.html);
        return { ok: true, id };
      }

      case 'ask': {
        const choices: string[] = Array.isArray(args.choices) ? args.choices.map(String) : [];
        const answer = await session.prompt(
          agent.name,
          String(args.question ?? ''),
          choices.map((label, i) => ({ id: `c${i}`, label })),
        );
        return { answer: choices[Number(answer.slice(1))] ?? answer };
      }

      default:
        return { error: `Unknown tool "${call.name}".` };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    note(`${call.name} failed`, message);
    return { error: message };
  }
}

/** Runs a program or capability and returns its output, or its schema if policy withholds it. */
async function runTarget(session: Session, agent: Agent, name: string, input: unknown, note: (text: string, detail?: string) => void) {
  note(`running ${label(name)}`);
  const { values, taint, timedOut, error } = await session.collect(agent.name, agent.name, name, input);
  if (error !== undefined) {
    const message = error instanceof Error ? error.message : String(error);
    // Errors must not carry values: a program can build one from data this agent may not read.
    if (session.readable(agent.name, taint)) throw error;
    note(`${label(name)} failed`, message);
    return {
      error: 'It failed after reading data you cannot read, so the message was shown only to the user.',
      ...(taint.declined.length ? { declined: taint.declined } : {}),
    };
  }
  if (timedOut && values.length === 0) {
    return { timedOut: true, error: `No value arrived within 4 s. It may be slow or stuck; nothing was read.` };
  }
  const output = values.length === 1 ? values[0] : values;
  const cut = timedOut ? { timedOut: true, note: 'Stopped after 4 s: these are the values so far.' } : {};
  if (await session.mayRead(agent.name, output, taint, label(name))) return { output, ...cut };
  return {
    ...cut,
    withheld: true,
    reason: taint.sensitive ? 'It derives from sensitive data.' : 'Your policy withholds it.',
    shownToUser: true,
    schema: await session.outputSchema(agent.name, name),
    next: 'You cannot read this. To combine or reshape it anyway, write a program; to present it, use show_view.',
  };
}

/** For `cat /caps/...`: the capability's flags and schema, as an agent sees it. */
export async function describeCap(session: Session, name: string): Promise<string | undefined> {
  const cap = session.caps.get(name);
  if (!cap) return undefined;
  const { type, effect, sensitive, external, description } = cap.invokable;
  await readFile(join(CAPS_DIR, `${name}.ts`));
  return `${description}\n${type} · effect ${effect} · ${sensitive ? 'sensitive' : 'not sensitive'} · ${external ? 'external' : 'local'}\n\n${cap.schemaSource}`;
}
