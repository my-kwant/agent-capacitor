import type { ToolSpec } from '@ajit/runtime';
import type { Message, Model } from './agent.ts';
import { isBuiltIn, type Agent } from '@ajit/core';

// Picks which agent a message without "@" goes to. The router sees only the
// user's words and what each agent can do: never data, so it needs no policy.

export const ROUTER = 'router';
/** Who the router's calls to the model are made as: a name only, since it reads no data. */
const routerAgent = { name: ROUTER };

/** About 26 tokens is a route call; the cap only stops a runaway reply. */
const ROUTING = { reasoning: 'none', maxTokens: 128, temperature: 0 } as const;

export type Route = { agent: string } | { none: true; reason: string };

/** The agents and what each can do. Changes only when an agent is created. */
export function routerPrompt(agents: readonly Agent[]): string {
	const agentLines = agents.map((agent) => {
		// What every agent has doesn't tell them apart.
		const own = agent.capabilities().filter((cap) => !isBuiltIn(cap));
		const descriptions = own.map((cap) => cap.capability.description);
		return `- ${agent.name}: ${descriptions.join('; ')}`;
	});
	const listed = agentLines.join('\n');
	return `You route the user's messages to the agent that can handle them. Call route exactly once.

Agents and what each can do:
${listed}

Every agent can also show its data as a live view or chart, and combine its capabilities in programs, so a request to show, chart or watch something goes to the agent that has that data.

Rules:
- Pick the agent whose capabilities fit the message.
- A follow-up ("and tomorrow?", "show that as a chart", "why?", "two more") names nothing new and only makes sense after the last answer: it goes to the agent that answered last.
- If the message needs several agents, pick the one that covers most of it.
- A request for something none of the capabilities do (booking, ordering, buying, anything not listed) is "none": say what is missing. Don't stretch an agent to fit.`;
}

const routeTool = (names: string[]): ToolSpec => ({
	name: 'route',
	description: 'Send the message to one agent.',
	parameters: {
		type: 'object',
		properties: {
			agent: { type: 'string', enum: [...names, 'none'] },
			reason: { type: 'string', description: 'Only for "none": what no agent can do.' },
		},
		required: ['agent'],
	},
});

export async function route(agents: readonly Agent[], model: Model, text: string, lastAgent: string | undefined): Promise<Route> {
	const names = agents.map((agent) => agent.name);
	if (names.length === 1) {
		return { agent: names[0]! };
	}

	// The last agent goes in the message, not the system prompt, so the prompt stays the same and stays cached.
	let userMessage = text;
	if (lastAgent) {
		userMessage = `(The agent that answered last: ${lastAgent}.)\n${text}`;
	}
	const messages: Message[] = [
		{ role: 'system', content: routerPrompt(agents) },
		{ role: 'user', content: userMessage },
	];
	const reply = await model.complete(routerAgent, messages, [routeTool(names)], ROUTING);
	const routeCall = reply.tool_calls?.find((call) => call.name === 'route');

	let picked: string | undefined;
	let reason = '';
	if (routeCall) {
		try {
			const args = JSON.parse(routeCall.arguments || '{}') as { agent?: string; reason?: string };
			picked = args.agent?.trim().toLowerCase();
			reason = args.reason ?? '';
		} catch {
			// Unreadable arguments: reported below as a reply that named no agent.
		}
	} else {
		// A model that answers in text: take the first agent it names.
		const replyText = reply.content ?? '';
		picked = names.find((name) => new RegExp(`\\b${name}\\b`, 'i').test(replyText));
	}

	const agent = names.find((name) => name.toLowerCase() === picked);
	if (agent) {
		return { agent };
	}

	// Say which way it failed, so a wrong "none" can be told from a reply that couldn't be read.
	if (picked === 'none') {
		return { none: true, reason: reason || 'the router said none, without a reason' };
	}
	const rawReply = routeCall ? routeCall.arguments : (reply.content ?? '');
	const said = rawReply.replace(/\s+/g, ' ').trim().slice(0, 120);
	if (said) {
		return { none: true, reason: `the router's reply named no agent: ${said}` };
	}
	return { none: true, reason: 'the router gave no reply' };
}
