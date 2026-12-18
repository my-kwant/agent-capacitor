import { isBuiltIn } from '@ajit/core';
import { DECLASSIFY_GUIDE, PROGRAMS_GUIDE, PROGRAM_RULES, TRIGGERS_GUIDE, describeCapability, viewsGuide, type AgentOperations } from '@ajit/runtime';

// What an agent in a harness is told. It has no system prompt of a-jit's, so
// all of it has to arrive through MCP: a few lines as the server's
// instructions, and the rest as the result of the first tool it is told to call.

/** Sent when a harness connects. Short: a harness may show it, cut it, or drop it. */
export const INSTRUCTIONS =
	'a-jit runs on the user\'s own machine. It gives you capabilities the user wrote, and a page in their browser where they see what you run, answer its questions and watch the views you make. Call list_capabilities before any other tool here: it says what you can use, and how programs and views are written.';

/** How a-jit works for an agent that reaches it from outside, how to write for it, and every capability it can use. */
export function harnessGuide(operations: AgentOperations): string {
	const { agent, views, extras } = operations;
	const entries = operations.capabilities().map((cap) => describeCapability(cap, 'full'));
	if (agent.capabilities().every(isBuiltIn)) {
		entries.unshift('(the user gave this agent no groups of capabilities yet)');
	}
	const declassify = extras.includes('declassify') ? DECLASSIFY_GUIDE : '';
	const triggers = extras.includes('triggers') ? TRIGGERS_GUIDE : '';
	return `${opening(agent.name)}${PROGRAMS_GUIDE}${PROGRAM_RULES}

${viewsGuide(views)}${declassify}${triggers}

## Your capabilities
${entries.join('\n\n')}`;
}

const opening = (agentName: string) => `You are connected to a-jit as "${agentName}". a-jit runs on the user's own machine. It gives you capabilities the user wrote, and a page in their browser where they see what you run, answer its questions and watch the views you make.

## How it works
- run_program runs a capability directly, named "caps/<group>/<name>", or a program you saved with write_program. Start with direct runs, one per city, symbol, query or source, and combine the results yourself.
- The user's rules decide what comes back to you. When output is withheld you get only its schema, and the user already sees the data on a-jit's page. Then show it better with show_view, or say that you can't read it. Never guess at data you didn't receive, and don't look for another way to get it.
- Some calls ask the user first: reading private data, and anything that changes something. The question appears on a-jit's page, not in this chat, and your call waits for their answer. When a call takes long, tell the user to look at a-jit's page.
- A view appears on a-jit's page, and runs there until the user stops it. You never see what it shows.
- If none of your capabilities can do what the user asks, say what is missing. Only the user adds capabilities.

## When to write a program
Write one with write_program only when direct runs can't do it:
- a live view that combines or reshapes several capabilities;
- output withheld from you that still has to be combined, filtered or summarised;
- a loop over many items.
To show one capability, give show_view the capability itself as its program, e.g. "caps/weather/hourly". No program needed.

`;
