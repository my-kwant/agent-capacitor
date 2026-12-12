import type { Message, Model, ToolSpec } from './agent.ts';
import { DEFAULT_POLICY, type Agent, type Session } from './session.ts';

// Picks which agent a message without "@" goes to. The router sees only the
// user's words and what each agent can do: never data, so it needs no policy.

export const ROUTER = 'router';
const routerAgent: Agent = { name: ROUTER, groups: [], policy: { ...DEFAULT_POLICY, read: 'deny', readSensitive: 'deny' } };

/** About 26 tokens is a route call; the cap only stops a runaway reply. */
const ROUTING = { reasoning: 'none', maxTokens: 128, temperature: 0 } as const;

export type Route = { agent: string } | { none: true; reason: string };

/** The agents and what each can do. Changes only when an agent is created. */
export function routerPrompt(session: Session): string {
  const agents = [...session.agents.values()]
    .map((agent) => `- ${agent.name}: ${session.capsFor(agent.name).map((c) => c.invokable.description).join('; ')}`)
    .join('\n');
  return `You route the user's messages to the agent that can handle them. Call route exactly once.

Agents and what each can do:
${agents}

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

export async function route(session: Session, model: Model, text: string, last: string | undefined): Promise<Route> {
  const names = [...session.agents.keys()];
  if (names.length === 1) return { agent: names[0]! };
  // `last` goes in the message, not the system prompt, so the prompt stays the same and stays cached.
  const messages: Message[] = [
    { role: 'system', content: routerPrompt(session) },
    { role: 'user', content: `${last ? `(The agent that answered last: ${last}.)\n` : ''}${text}` },
  ];
  // Routing is a small side request: no reasoning, a short reply, the same answer each time.
  const reply = await model.complete(routerAgent, messages, [routeTool(names)], ROUTING);
  const call = reply.tool_calls?.find((c) => c.name === 'route');
  let picked: string | undefined;
  let reason = '';
  if (call) {
    try {
      const args = JSON.parse(call.arguments || '{}') as { agent?: string; reason?: string };
      picked = args.agent?.trim().toLowerCase();
      reason = args.reason ?? '';
    } catch {}
  } else {
    // A model that answers in text: take the first agent it names.
    picked = names.find((n) => new RegExp(`\\b${n}\\b`, 'i').test(reply.content ?? ''));
  }
  const agent = names.find((n) => n.toLowerCase() === picked);
  if (agent) return { agent };
  // Say which way it failed, so a wrong "none" can be told from a reply that couldn't be read.
  if (picked === 'none') return { none: true, reason: reason || 'the router said none, without a reason' };
  const said = (call ? call.arguments : reply.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  return { none: true, reason: said ? `the router's reply named no agent: ${said}` : 'the router gave no reply' };
}
