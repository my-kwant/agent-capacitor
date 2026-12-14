import { PROGRAM_NAME, asAgent, newTaint, type Observable, type Agent, type Choice, type Runtime } from '@ajit/core';
import { stamped, systemClock, type Clock } from './clock.ts';
import { systemPrompt } from './prompt.ts';
import { DEFAULT_VIEWS, compileView, viewModules, type ViewSetup } from './views.ts';

// One agent's conversation: a model, four tools, and a prompt that says what
// it can reach. Its output can only reach it through run_program.

/** Where an agent's turn shows up for the user. The app decides how it looks. */
export type Surface = {
  /** A line the agent or the system says. */
  say(who: string, text: string): void;
  /** What the agent is doing, with optional detail. */
  note(who: string, text: string, detail?: string): void;
  busy(who: string, busy: boolean): void;
  /** The agent's own question. Resolves with a choice's id, or the typed answer. */
  ask(who: string, question: string, choices: Choice[]): Promise<string>;
  /** Shows a compiled view fed by `values` until it ends or the user stops it. Returns the view's id. */
  /** Shows a view fed by `values`. The surface subscribes, which starts the run, and unsubscribes when the view is stopped. */
  startView(who: string, title: string, html: string, values: Observable<unknown>): string;
};

/**
 * `raw` is the provider's own tool call, kept untouched and sent back as it
 * came: providers attach fields a-jit doesn't know (Gemini's thought_signature).
 */
export type ToolCall = { id: string; name: string; arguments: string; raw?: unknown };
export type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

/** `usage`: tokens the call used, when the endpoint says. Only evals read it. */
export type Reply = { content: string | null; tool_calls?: ToolCall[]; usage?: { prompt: number; completion: number } };
export type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> };
/** Per-call settings, for small side requests such as routing. Agents' own turns use the defaults. */
export type CallOptions = { reasoning?: 'none' | 'low' | 'medium' | 'high'; maxTokens?: number; temperature?: number };
export type Model = { complete(agent: Agent, messages: Message[], tools: ToolSpec[], options?: CallOptions): Promise<Reply> };

const MAX_STEPS = 16;

/** What run_program and show_view take: a program's name, or a capability as "caps/<group>/<name>". */
const TARGET = /^(caps\/[\w-]+\/[\w-]+|[a-z][a-z0-9-]{0,40})$/;

/** How a target is named to the user: a capability as itself, a program as its file. */
function label(target: string): string {
  if (target.startsWith('caps/')) {
    return target;
  }
  return `~/${target}.ts`;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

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
      'Show the user a live view: a React component fed by one of your programs, or by a capability directly. It runs until that ends. You never see what it shows.',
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

/** How a conversation runs, where it differs from the app's. */
export type ConverseSettings = {
  /** What "now" is, stamped on each user message. */
  clock?: Clock;
  /** What views are built with, and told about in the prompt. */
  views?: ViewSetup;
};

/** Runs one user message through the agent until it answers in text. */
export async function converse(
  runtime: Runtime,
  surface: Surface,
  model: Model,
  agent: Agent,
  history: Message[],
  text: string,
  { clock = systemClock, views = DEFAULT_VIEWS }: ConverseSettings = {},
) {
  history[0] = { role: 'system', content: await systemPrompt(runtime, agent, 'full', views) };
  history.push({ role: 'user', content: stamped(text, clock) });
  surface.busy(agent.name, true);
  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const reply = await model.complete(agent, history, TOOLS);
      const toolCalls = reply.tool_calls ?? [];

      const assistantMessage: Message = { role: 'assistant', content: reply.content };
      if (toolCalls.length > 0) {
        assistantMessage.tool_calls = toolCalls;
      }
      history.push(assistantMessage);

      const replyText = reply.content?.trim();
      if (replyText) {
        surface.say(agent.name, replyText);
      }
      if (toolCalls.length === 0) {
        return;
      }

      // Calls in one reply run together, like independent tool calls anywhere.
      const results = await Promise.all(toolCalls.map((call) => runTool(runtime, surface, agent, call, views)));
      toolCalls.forEach((call, index) => {
        history.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(results[index]) });
      });
    }
    surface.say('system', `${agent.name} stopped after ${MAX_STEPS} steps.`);
  } catch (err) {
    surface.say('system', `${agent.name} failed: ${errorMessage(err)}`);
  } finally {
    surface.busy(agent.name, false);
  }
}

type Note = (text: string, detail?: string) => void;

async function runTool(runtime: Runtime, surface: Surface, agent: Agent, call: ToolCall, views: ViewSetup): Promise<unknown> {
  let args: Record<string, any> = {};
  try {
    if (call.arguments.trim()) {
      args = JSON.parse(call.arguments);
    }
  } catch {
    return { error: 'Arguments are not valid JSON.' };
  }
  const note: Note = (text, detail) => {
    surface.note(agent.name, text, detail);
  };

  try {
    switch (call.name) {
      case 'write_program':
        return await writeProgram(runtime, agent, args, note);
      case 'run_program':
        return await runProgram(runtime, agent, args, note);
      case 'show_view':
        return await showView(runtime, surface, agent, args, note, views);
      case 'ask':
        return await askUser(surface, agent, args);
      default:
        return { error: `Unknown tool "${call.name}".` };
    }
  } catch (err) {
    const message = errorMessage(err);
    note(`${call.name} failed`, message);
    return { error: message };
  }
}

async function writeProgram(runtime: Runtime, agent: Agent, args: Record<string, any>, note: Note) {
  const name = String(args.name ?? '');
  if (!PROGRAM_NAME.test(name)) {
    return { error: 'Invalid name: use lowercase letters, digits and "-".' };
  }
  const source = String(args.source ?? '');
  const result = await runtime.programs.save(agent.name, agent.groups, name, source);
  if (result.ok) {
    note(`wrote ~/${name}.ts`, source);
  } else {
    note(`~/${name}.ts has type errors`, result.errors);
  }
  return result;
}

async function runProgram(runtime: Runtime, agent: Agent, args: Record<string, any>, note: Note) {
  const name = String(args.name ?? '');
  if (!TARGET.test(name)) {
    return { error: 'Invalid name: give a program name or "caps/<group>/<name>".' };
  }
  return await runTarget(runtime, agent, name, args.input, note);
}

async function showView(runtime: Runtime, surface: Surface, agent: Agent, args: Record<string, any>, note: Note, views: ViewSetup) {
  const program = String(args.program ?? '');
  if (!TARGET.test(program)) {
    return { error: 'Invalid program: give a program name or "caps/<group>/<name>".' };
  }
  const viewSource = String(args.source ?? '');
  // Resolved for this agent: the view opens it without knowing whether it is a capability or a program.
  const source = runtime.resolve(asAgent(agent), agent.name, program);
  if (source.shape?.gives === 'none') {
    return { error: `${program} gives nothing, so a view has nothing to show. Run it with run_program.` };
  }

  const checked = await runtime.programs.checkView(agent.name, agent.groups, program, viewSource, viewModules(views));
  if (!checked.ok) {
    note('view has type errors', checked.errors);
    return checked;
  }
  const compiled = await compileView(viewSource, views);
  if (!compiled.ok) {
    note('view failed to compile', compiled.errors);
    return compiled;
  }

  // The view runs the program itself, with its own taint: nothing it shows comes back here.
  const input = args.input;
  const title = String(args.title ?? program);
  const { values } = source.open(input, { taint: newTaint() });
  const id = surface.startView(agent.name, title, compiled.html, values);
  return { ok: true, id };
}

async function askUser(surface: Surface, agent: Agent, args: Record<string, any>) {
  let choiceLabels: string[] = [];
  if (Array.isArray(args.choices)) {
    choiceLabels = args.choices.map(String);
  }
  const choices: Choice[] = choiceLabels.map((choiceLabel, index) => ({ id: `c${index}`, label: choiceLabel }));
  const answer = await surface.ask(agent.name, String(args.question ?? ''), choices);

  // A chosen option comes back as its id ("c2"); a typed answer comes back as itself.
  const chosenIndex = Number(answer.slice(1));
  const chosenLabel = choiceLabels[chosenIndex];
  return { answer: chosenLabel ?? answer };
}

/**
 * How long a run may take. Something that gives one value is waited for, up
 * to a minute (the most `sleep` allows), since its answer may take time, such
 * as averaging the next five readings. A stream is sampled: what arrives in
 * the first seconds.
 */
const LIMIT = { one: 60_000, many: 4_000 };

/**
 * Runs a program or capability and turns how it ended into the tool result
 * the agent gets.
 *
 * A run that read data this agent may not read gives one result however it
 * ended: `withheld()`, with the schemas the run declares. Otherwise a program
 * could signal a secret through how it ends (throw if the salary is over
 * 150k, return if not), one bit per run. The user still sees the real ending.
 *
 * Any other run gives:
 *   - failed: the error;
 *   - done, for one that gives nothing: there is no output to ask about;
 *   - timed out with nothing: a notice that nothing arrived;
 *   - otherwise: the values, cut short if its time ran out. If policy asks,
 *     the user decides, and a "no" gives the same `withheld()`.
 *
 * What still differs is timing: how long a run takes, and whether the user
 * was asked first.
 */
async function runTarget(runtime: Runtime, agent: Agent, name: string, input: unknown, note: Note) {
  note(`running ${label(name)}`);
  const run = await runtime.collect({ who: asAgent(agent), owner: agent.name, name, input, maxValues: 10, limit: LIMIT });
  const seconds = run.limit / 1000;
  const { ending } = run;
  const readable = runtime.readable(agent, run.taint);
  const withheld = async () => withheldResult(run.schema, await runtime.readableInstead(agent, agent.name, name));

  if (ending.kind === 'failed') {
    if (readable) {
      // The error reaches the agent, and with it whatever the run held.
      runtime.absorb(agent, run.taint);
      throw ending.error;
    }
    note(`${label(name)} failed`, errorMessage(ending.error));
    return withheld();
  }
  if (ending.kind === 'timed-out' && run.values.length === 0) {
    if (readable) {
      return { timedOut: true, error: `No value arrived within ${seconds} s. It may be slow or stuck; nothing was read.` };
    }
    note(`${label(name)} gave nothing within ${seconds} s`);
    return withheld();
  }

  if (run.gives === 'none') {
    // Nothing to read, but that it finished is derived from whatever it read on the way.
    if (!readable) {
      return withheld();
    }
    runtime.absorb(agent, run.taint);
    return { done: true };
  }

  let output: unknown = run.values;
  if (run.values.length === 1) {
    output = run.values[0];
  }

  const mayRead = await runtime.mayRead(agent, output, run.taint, label(name));
  if (!mayRead) {
    return withheld();
  }
  if (ending.kind === 'timed-out') {
    return { output, timedOut: true, note: `Stopped after ${seconds} s: these are the values so far.` };
  }
  return { output };
}

/**
 * What the agent gets for a run it may not read, however the run ended. Built
 * only from what the program declares and imports, never from what happened,
 * so two withheld runs look the same. `instead`: projections of what it
 * imports that the agent may read.
 */
function withheldResult(schema: string | undefined, instead: string[]) {
  const result: Record<string, unknown> = {
    withheld: true,
    reason: 'It read data you may not read. The user saw how it ended: its output, or its error.',
    schema: schema || 'It declares no schemas: its output is whatever your code returns.',
    next: 'You cannot read this. To combine or reshape it anyway, write a program; to present it, use show_view.',
  };
  if (instead.length > 0) {
    result.instead = `You may read these projections of what it imports: ${instead.join(' ')}`;
  }
  return result;
}
