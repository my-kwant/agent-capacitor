import { isBuiltIn, type Agent } from '@ajit/core';
import { DECLASSIFY_GUIDE, DEFAULT_VIEWS, PROGRAMS_GUIDE, PROGRAM_RULES, TRIGGERS_GUIDE, describeCapability, listCapabilities, viewsGuide, type Extra, type Listing, type ViewSetup } from '@ajit/runtime';

// What an agent is told: how to answer, how to write programs and views, and
// every capability it can reach.

export async function systemPrompt(agent: Agent, listingStyle: Listing = 'full', views: ViewSetup = DEFAULT_VIEWS, extras: readonly Extra[] = []): Promise<string> {
	const entries = listCapabilities(agent).map((cap) => describeCapability(cap, listingStyle));
	if (agent.capabilities().every(isBuiltIn)) {
		entries.unshift('(no groups yet: ask root to add some)');
	}
	const listing = entries.join('\n\n');
	return `${INSTRUCTIONS(agent.name, views)}${extras.includes('declassify') ? DECLASSIFY_GUIDE : ''}${extras.includes('triggers') ? TRIGGERS_GUIDE : ''}

## Your capabilities
${listing}

Keep replies short.`;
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

${PROGRAMS_GUIDE}${PROGRAM_RULES}

${viewsGuide(views)}`;
