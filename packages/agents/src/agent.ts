import { NOTHING_HELD, PROGRAM_NAME, deliver, newTaint, targetLabel, type Observable, type Agent, type Choice, type Gate, type Principal } from '@ajit/core';
import { stamped, systemClock, type Clock } from './clock.ts';
import { systemPrompt } from './prompt.ts';
import { DEFAULT_VIEWS, compileView, viewImports, type ViewSetup } from './views.ts';

// One agent's turn: a model, four tools, and a prompt that says what it can
// reach. Its output can only reach it through run_program. The messages are
// the agent's own (`agent.conversation`): a turn reads them and keeps what it added.

/** Where an agent's turn shows up for the user. The app decides how it looks. */
export type Surface = {
  /** A line the agent or the system says. */
  say(who: string, text: string): void;
  /** What the agent is doing, with optional detail. */
  note(who: string, text: string, detail?: string): void;
  busy(who: string, busy: boolean): void;
  /** The agent's own question. Resolves with a choice's id, or the typed answer. */
  ask(who: string, question: string, choices: Choice[]): Promise<string>;
  /** Shows a view fed by `values`. The surface subscribes, which starts the run, and unsubscribes when the view is stopped. */
  startView(who: string, title: string, html: string, values: Observable<unknown>, call: ViewCall): string;
};

/** Opens what a view calls: a capability as "caps/<group>/<name>", with its input. */
export type ViewCall = (name: string, input: unknown) => Observable<unknown>;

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
/** `agent`: who the call is made as, by name. */
export type Model = { complete(agent: { name: string }, messages: Message[], tools: ToolSpec[], options?: CallOptions): Promise<Reply> };

const MAX_STEPS = 16;

/** What run_program and show_view take: a program's name, or a capability as "caps/<group>/<name>". */
const TARGET = /^(caps\/[\w-]+\/[\w-]+|[a-z][a-z0-9-]{0,40})$/;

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

/** Runs one user message through the agent until it answers in text, and keeps the conversation it grew. */
export async function converse(
  gate: Gate,
  surface: Surface,
  model: Model,
  agent: Agent,
  text: string,
  { clock = systemClock, views = DEFAULT_VIEWS }: ConverseSettings = {},
) {
  const history = [...(agent.conversation.messages as Message[])];
  history[0] = { role: 'system', content: await systemPrompt(agent, 'full', views) };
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
      const results = await Promise.all(toolCalls.map((call) => runTool(gate, surface, agent, call, views)));
      toolCalls.forEach((call, index) => {
        history.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(results[index]) });
      });
    }
    surface.say('system', `${agent.name} stopped after ${MAX_STEPS} steps.`);
  } catch (err) {
    surface.say('system', `${agent.name} failed: ${errorMessage(err)}`);
  } finally {
    agent.conversation.keep(history);
    surface.busy(agent.name, false);
  }
}

type Note = (text: string, detail?: string) => void;

async function runTool(gate: Gate, surface: Surface, agent: Agent, call: ToolCall, views: ViewSetup): Promise<unknown> {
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
        return await writeProgram(agent, args, note);
      case 'run_program':
        return await runProgram(gate, agent, args, note);
      case 'show_view':
        return await showView(gate, surface, agent, args, note, views);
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

async function writeProgram(agent: Agent, args: Record<string, any>, note: Note) {
  const name = String(args.name ?? '');
  if (!PROGRAM_NAME.test(name)) {
    return { error: 'Invalid name: use lowercase letters, digits and "-".' };
  }
  const source = String(args.source ?? '');
  const result = await agent.programs.save(name, source);
  if (result.ok) {
    note(`wrote ~/${name}.ts`, source);
  } else {
    note(`~/${name}.ts has type errors`, result.errors);
  }
  return result;
}

async function runProgram(gate: Gate, agent: Agent, args: Record<string, any>, note: Note) {
  const name = String(args.name ?? '');
  if (!TARGET.test(name)) {
    return { error: 'Invalid name: give a program name or "caps/<group>/<name>".' };
  }
  return await runTarget(gate, agent, name, args.input, note);
}

async function showView(gate: Gate, surface: Surface, agent: Agent, args: Record<string, any>, note: Note, views: ViewSetup) {
  const program = String(args.program ?? '');
  if (!TARGET.test(program)) {
    return { error: 'Invalid program: give a program name or "caps/<group>/<name>".' };
  }
  const viewSource = String(args.source ?? '');
  // Resolved for this agent: the view opens it without knowing whether it is a capability or a program.
  const source = gate.resolve(agent, agent, program);
  if (source.shape?.gives === 'none') {
    return { error: `${program} gives nothing, so a view has nothing to show. Run it with run_program.` };
  }

  const checked = await agent.programs.checkView(program, viewSource, viewImports(views));
  if (!checked.ok) {
    note('view has type errors', checked.errors);
    return checked;
  }
  const compiled = await compileView(viewSource, views, (capName) => gate.caps.get(capName)?.gives);
  if (!compiled.ok) {
    note('view failed to compile', compiled.errors);
    return compiled;
  }

  // The view runs the program itself, with its own taint: nothing it shows comes back here.
  const input = args.input;
  const title = String(args.title ?? program);
  const taint = newTaint();
  const { values } = source.open(input, { taint });
  // What the view calls runs for the view: its agent's reach and rules, holding what the view has read so far.
  const view = viewPrincipal(agent, title);
  const call: ViewCall = (name, callInput) => gate.resolve(view, undefined, name).open(callInput, { taint }).values;
  const id = surface.startView(agent.name, title, compiled.html, values, call);
  return { ok: true, id };
}

/**
 * Who a view's calls are for. It reaches what its agent reaches and follows
 * its agent's rules. It holds nothing of its own: what the view has read is
 * the taint its calls are opened with, not what the agent's conversation
 * holds. It has nowhere to keep an "always", so one is never offered: a
 * script in the view could otherwise press the button from then on.
 */
function viewPrincipal(agent: Agent, title: string): Principal {
  const shortTitle = title.replace(/\s+/g, ' ').trim().slice(0, 40);
  return {
    name: `${agent.name}'s view "${shortTitle}"`,
    reaches: (cap) => agent.reaches(cap),
    ruleFor: (subjectName, action) => agent.ruleFor(subjectName, action),
    holds: NOTHING_HELD,
    rules: undefined,
  };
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
 * Runs a program or capability for the agent and words what its
 * conversation received as a tool result. What it may receive is the
 * agent sink's decision (`deliver`); this only chooses the words.
 */
async function runTarget(gate: Gate, agent: Agent, name: string, input: unknown, note: Note) {
  note(`running ${targetLabel(name)}`);
  const delivery = await deliver(gate, agent, { name, input, maxValues: 10, limit: LIMIT });
  switch (delivery.kind) {
    case 'failed':
      throw delivery.error;
    case 'nothing-arrived':
      return { timedOut: true, error: `No value arrived within ${delivery.afterMs / 1000} s. It may be slow or stuck; nothing was read.` };
    case 'done':
      return { done: true };
    case 'withheld':
      return withheldResult(delivery.schema, delivery.instead);
    case 'output':
      if (delivery.cutShortAfterMs !== undefined) {
        return { output: delivery.output, timedOut: true, note: `Stopped after ${delivery.cutShortAfterMs / 1000} s: these are the values so far.` };
      }
      return { output: delivery.output };
  }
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
