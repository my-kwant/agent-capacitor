import { PROGRAM_NAME, Run, askTheUser, declassify, deliver, targetLabel, type Observable, type Agent, type Choice, type Gate, type Invoker, type Signal, type Triggers } from '@ajit/core';
import { stamped, systemClock, type Clock } from './clock.ts';
import { systemPrompt, type Extra } from './prompt.ts';
import { DEFAULT_VIEWS, compileView, viewImports, type ViewSetup } from './views.ts';

// One agent's turn: a model, its tools, and a prompt that says what it can
// reach. Its output can only reach it through run_program. The messages are
// the agent's own (`agent.conversation`): a turn reads them and keeps what it
// added.

/** Where an agent's turn shows up for the user. The app decides how it looks. */
export type Surface = {
	/** A line the agent or the system says. */
	say(who: string, text: string): void;
	/** What the agent is doing, with optional detail. */
	note(who: string, text: string, detail?: string): void;
	busy(who: string, busy: boolean): void;
	/** The agent's own question. Resolves with a choice's id, or the typed answer. */
	ask(who: string, question: string, choices: Choice[]): Promise<string>;
	/** Shows a view fed by `signals`. The surface subscribes, which starts the run, and unsubscribes when the view is stopped. */
	startView(who: string, title: string, html: string, signals: Observable<Signal>, call: ViewCall): string;
};

/** Opens what a view calls: a capability as "caps/<group>/<name>", with its input. */
export type ViewCall = (name: string, input: unknown) => Observable<Signal>;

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

/** Offered where the app says so. */
export const DECLASSIFY_TOOL: ToolSpec = {
	name: 'declassify',
	description:
		'Ask the user to let you read what one of your programs makes of a private capability\'s output. The program gets the value as its input, calls nothing, and exports its "output" schema. Returns its result, or "withheld".',
	parameters: {
		type: 'object',
		properties: {
			source: { type: 'string', description: 'The private capability, such as "caps/nas/disks". It must give one value.' },
			input: { description: "The capability's input. Omit if it has none." },
			program: { type: 'string', description: 'The program that reduces it.' },
		},
		required: ['source', 'program'],
	},
};

/** Offered where programs can be attached. */
export const TRIGGER_TOOLS: ToolSpec[] = [
	{
		name: 'attach',
		description:
			'Keep something going after this conversation: each value the trigger gives starts a run of the program. The user approves it first. What the program returns is dropped, so it should notify or change something. It lasts until detached, or until a-jit restarts. Returns an id.',
		parameters: {
			type: 'object',
			properties: {
				trigger: { type: 'string', description: 'What says when: one of your programs that returns an Observable, or a stream such as "caps/nas/telemetry".' },
				input: { description: "The trigger's input. Omit if it has none." },
				program: { type: 'string', description: 'What to run: one of your programs that returns a promise, or a capability. It gets the value as its input, if it takes one.' },
				keep: {
					type: 'string',
					enum: ['none', 'all'],
					description: 'Values that arrive while a run is going: "none" (default) skips them, when only the latest matters; "all" queues them, when each one matters, such as each new email.',
				},
			},
			required: ['trigger', 'program'],
		},
	},
	{
		name: 'detach',
		description: 'Stop something you attached. Omit the id to list what you have attached.',
		parameters: {
			type: 'object',
			properties: { id: { type: 'string', description: 'From attach, such as "t1".' } },
		},
	},
];

/** How a conversation runs, where it differs from the app's. */
export type ConverseSettings = {
	/** What "now" is, stamped on each user message. */
	clock?: Clock;
	/** What views are built with, and told about in the prompt. */
	views?: ViewSetup;
	/** Where the agent's programs are attached. Left out, it isn't told that they can be. */
	triggers?: Triggers;
	/** Whether it may ask to read what its own program makes of private data, where it has any it must ask about. Absent unless set. */
	declassify?: 'offered' | 'absent';
};

/** Offered where it can't help, the tool is tried first and wastes the turn. */
function hasSomethingToReduce(agent: Agent): boolean {
	return agent.capabilities().some((cap) => cap.capability.sensitive && cap.gives === 'one' && agent.ruleFor(cap.name, 'read') === 'ask');
}

/** Runs one user message through the agent until it answers in text, and keeps the conversation it grew. */
export async function converse(
	gate: Gate,
	surface: Surface,
	model: Model,
	agent: Agent,
	text: string,
	{ clock = systemClock, views = DEFAULT_VIEWS, triggers, declassify: declassifying = 'absent' }: ConverseSettings = {},
) {
	const extras: Extra[] = [];
	const tools = [...TOOLS];
	if (declassifying === 'offered' && hasSomethingToReduce(agent)) {
		extras.push('declassify');
		tools.push(DECLASSIFY_TOOL);
	}
	if (triggers) {
		extras.push('triggers');
		tools.push(...TRIGGER_TOOLS);
	}
	const offers: Offers = { views, extras, triggers };
	const history = [...(agent.conversation.messages as Message[])];
	history[0] = { role: 'system', content: await systemPrompt(agent, 'full', views, extras) };
	history.push({ role: 'user', content: stamped(text, clock) });
	surface.busy(agent.name, true);
	try {
		for (let step = 0; step < MAX_STEPS; step++) {
			const reply = await model.complete(agent, history, tools);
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
			const results = await Promise.all(toolCalls.map((call) => runTool(gate, surface, agent, call, offers)));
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

/** What this conversation's tools work with, beyond the gate. */
type Offers = { views: ViewSetup; extras: readonly Extra[]; triggers: Triggers | undefined };

async function runTool(gate: Gate, surface: Surface, agent: Agent, call: ToolCall, { views, extras, triggers }: Offers): Promise<unknown> {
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
				return await runProgram(gate, agent, args, note, extras);
			case 'show_view':
				return await showView(gate, surface, agent, args, note, views);
			case 'declassify':
				return extras.includes('declassify') ? await declassifyOutput(gate, agent, args, note) : { error: 'Unknown tool "declassify".' };
			case 'ask':
				return await askUser(surface, agent, args);
			case 'attach':
				return triggers ? await attachProgram(triggers, agent, args, note) : NO_TRIGGERS;
			case 'detach':
				return triggers ? detachProgram(triggers, agent, args, note) : NO_TRIGGERS;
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

async function runProgram(gate: Gate, agent: Agent, args: Record<string, any>, note: Note, extras: readonly Extra[]) {
	const name = String(args.name ?? '');
	if (!TARGET.test(name)) {
		return { error: 'Invalid name: give a program name or "caps/<group>/<name>".' };
	}
	return await runTarget(gate, agent, name, args.input, note, extras);
}

async function declassifyOutput(gate: Gate, agent: Agent, args: Record<string, any>, note: Note) {
	const source = String(args.source ?? '');
	const program = String(args.program ?? '');
	note(`reducing ${source} with ${targetLabel(program)}`);
	const result = await declassify(gate, agent, { source, program, input: args.input, limit: LIMIT });
	switch (result.kind) {
		case 'output':
			return { output: result.output };
		case 'refused':
			note(`${targetLabel(program)} was not used`, result.reason);
			return { error: result.reason };
		case 'withheld':
			return { withheld: true, reason: 'You did not get the result. The user saw what happened.' };
	}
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

	// One run for the view: its program and its own calls add to the same labels, and nothing it shows comes back here.
	const input = args.input;
	const title = String(args.title ?? program);
	// Made after the check, which adds the labels of the view's program to the agent's.
	const view = viewInvoker(agent, title);
	const run = Run.startedBy(view);
	const { signals } = source.open(input, run);
	const call: ViewCall = (name, callInput) => gate.resolve(view, undefined, name).open(callInput, run).signals;
	const id = surface.startView(agent.name, title, compiled.html, signals, call);
	return { ok: true, id };
}

/**
 * Who a view's calls are for: its agent's reach and rules. The agent may have
 * written anything it held into the view, so the view starts out holding that.
 */
function viewInvoker(agent: Agent, title: string): Invoker {
	const shortTitle = title.replace(/\s+/g, ' ').trim().slice(0, 40);
	return {
		name: `${agent.name}'s view "${shortTitle}"`,
		sender: agent.name,
		reaches: (cap) => agent.reaches(cap),
		ruleFor: (subjectName, action) => agent.ruleFor(subjectName, action),
		holds: agent.conversation.holds,
		grants: [],
		// No "always": a script in the view could press the button from then on.
		rules: undefined,
		escalate: askTheUser,
	};
}

const NO_TRIGGERS = { error: 'Nothing can be attached here.' };

async function attachProgram(triggers: Triggers, agent: Agent, args: Record<string, any>, note: Note) {
	const trigger = String(args.trigger ?? '');
	const program = String(args.program ?? '');
	for (const name of [trigger, program]) {
		if (!TARGET.test(name)) {
			return { error: `Invalid name "${name}": give a program name or "caps/<group>/<name>".` };
		}
	}
	const keep = args.keep ?? 'none';
	if (keep !== 'none' && keep !== 'all') {
		return { error: 'Invalid keep: use "none" or "all".' };
	}
	const attached = await triggers.attach(agent, { trigger, program, keep, input: args.input });
	if (attached.ok) {
		note(`attached ${targetLabel(program)} to ${targetLabel(trigger)} as ${attached.id}`);
	} else {
		note(`${targetLabel(program)} was not attached to ${targetLabel(trigger)}`, attached.error);
	}
	return attached;
}

function detachProgram(triggers: Triggers, agent: Agent, args: Record<string, any>, note: Note) {
	const attached = () => triggers.knownTo(agent).map(({ id, trigger, program, keep }) => ({ id, trigger, program, keep }));
	if (args.id === undefined) {
		return { attached: attached() };
	}
	const id = String(args.id);
	if (!triggers.detach(id, agent)) {
		return { error: `You have nothing attached as "${id}".`, attached: attached() };
	}
	note(`detached ${id}`);
	return { ok: true };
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
async function runTarget(gate: Gate, agent: Agent, name: string, input: unknown, note: Note, extras: readonly Extra[]) {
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
			return withheldResult(delivery.schema, delivery.instead, extras);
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
function withheldResult(schema: string | undefined, instead: string[], extras: readonly Extra[]) {
	const result: Record<string, unknown> = {
		withheld: true,
		reason: 'It read data you may not read. The user saw how it ended: its output, or its error.',
		schema: schema || 'None to show: its output is whatever your code returns.',
		next: `You cannot read this. To combine or reshape it anyway, write a program; to present it, use show_view.${extras.includes('declassify') ? ' If your answer needs part of it, reduce it to that with declassify.' : ''}`,
	};
	if (instead.length > 0) {
		result.instead = `You may read these projections of what it imports: ${instead.join(' ')}`;
	}
	return result;
}
