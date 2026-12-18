import { TOOLS as OPERATION_TOOLS, callTool, extraTools, type AgentOperations, type ToolSpec } from '@ajit/runtime';
import type { Choice } from '@ajit/core';
import { stamped, systemClock, type Clock } from './clock.ts';
import { systemPrompt } from './prompt.ts';

// One agent's turn: a model, the tools a-jit offers it, and a prompt that says
// what it can reach. What the tools do is the runtime's (`@ajit/runtime`); the
// loop, and asking the user a question of its own, are all that is here. The
// messages are the agent's own (`agent.conversation`): a turn reads them and
// keeps what it added.

/** Where an agent's turn shows up for the user. The app decides how it looks. */
export type Surface = {
	/** A line the agent or the system says. */
	say(who: string, text: string): void;
	busy(who: string, busy: boolean): void;
	/** The agent's own question. Resolves with a choice's id, or the typed answer. */
	ask(who: string, question: string, choices: Choice[]): Promise<string>;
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
/** Per-call settings, for small side requests such as routing. Agents' own turns use the defaults. */
export type CallOptions = { reasoning?: 'none' | 'low' | 'medium' | 'high'; maxTokens?: number; temperature?: number };
/** `agent`: who the call is made as, by name. */
export type Model = { complete(agent: { name: string }, messages: Message[], tools: ToolSpec[], options?: CallOptions): Promise<Reply> };

const MAX_STEPS = 16;

function errorMessage(err: unknown): string {
	if (err instanceof Error) {
		return err.message;
	}
	return String(err);
}

/** The loop's own tool: a harness that connects from outside has its own way to ask. */
const ASK_TOOL: ToolSpec = {
	name: 'ask',
	description: 'Ask the user a question. Give choices for a multiple-choice question, or none for a free answer. Use only when you must.',
	parameters: {
		type: 'object',
		properties: { question: { type: 'string' }, choices: { type: 'array', items: { type: 'string' } } },
		required: ['question'],
	},
};

/** What every agent of the loop is offered. */
export const TOOLS: ToolSpec[] = [...OPERATION_TOOLS, ASK_TOOL];

/** How a conversation runs, where it differs from the app's. */
export type ConverseSettings = {
	/** What "now" is, stamped on each user message. */
	clock?: Clock;
};

/** Runs one user message through the agent until it answers in text, and keeps the conversation it grew. */
export async function converse(operations: AgentOperations, surface: Surface, model: Model, text: string, { clock = systemClock }: ConverseSettings = {}) {
	const { agent, views, extras } = operations;
	const tools = [...TOOLS, ...extraTools(extras)];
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
			const results = await Promise.all(toolCalls.map((call) => runTool(operations, surface, call)));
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

async function runTool(operations: AgentOperations, surface: Surface, call: ToolCall): Promise<unknown> {
	let args: Record<string, any> = {};
	try {
		if (call.arguments.trim()) {
			args = JSON.parse(call.arguments);
		}
	} catch {
		return { error: 'Arguments are not valid JSON.' };
	}
	if (call.name !== 'ask') {
		return callTool(operations, call.name, args);
	}
	try {
		return await askUser(surface, operations.agent.name, args);
	} catch (err) {
		return { error: errorMessage(err) };
	}
}

async function askUser(surface: Surface, agentName: string, args: Record<string, any>) {
	let choiceLabels: string[] = [];
	if (Array.isArray(args.choices)) {
		choiceLabels = args.choices.map(String);
	}
	const choices: Choice[] = choiceLabels.map((choiceLabel, index) => ({ id: `c${index}`, label: choiceLabel }));
	const answer = await surface.ask(agentName, String(args.question ?? ''), choices);

	// A chosen option comes back as its id ("c2"); a typed answer comes back as itself.
	const chosenIndex = Number(answer.slice(1));
	const chosenLabel = choiceLabels[chosenIndex];
	return { answer: chosenLabel ?? answer };
}
