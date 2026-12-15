import type { Agent } from '../agents/agents.ts';
import { strictest, type Rule } from '../policy/rule.ts';
import { NO_RECORD, type Held } from '../policy/taint.ts';
import type { Approval, Choice, GateUi } from './ui.ts';

/** Whether `agent` may read output derived from `held`: the strictest rule across its sources. */
export function readRule(agent: Agent, held: Held): Rule {
	return strictest(agent.readRules(held).map(({ rule }) => rule));
}

/** Whether it may without being asked. A run that read nothing is readable. */
export function readable(agent: Agent, held: Held): boolean {
	return readRule(agent, held) === 'allow';
}

/**
 * Shows an output to the user, and says whether `agent` may have it, asking if
 * the rule says to. What it may have is added to its conversation here, so no
 * sink can hand over output without recording it.
 */
export async function mayRead(ui: GateUi, agent: Agent, value: unknown, held: Held, title: string): Promise<boolean> {
	const rule = readRule(agent, held);
	if (rule === 'allow') {
		ui.show(title, value, agent.name);
		agent.conversation.absorb(held);
		return true;
	}
	const rules = agent.readRules(held);
	ui.show(title, value);
	if (rule === 'deny') {
		return false;
	}

	const asking = rules.filter((source) => source.rule === 'ask').map(({ source }) => source);
	const allowed = rules.filter((source) => source.rule === 'allow').map(({ source }) => source);
	const answer = await ui.ask(readQuestion(agent, held, asking, allowed));
	if (answer === 'no') {
		return false;
	}
	if (answer === 'always') {
		allowAlways(ui, agent, asking);
	}
	agent.conversation.absorb(held);
	return true;
}

function readQuestion(agent: Agent, held: Held, asking: string[], allowed: string[]): Approval {
	const isPrivate = held.labels.has('sensitive');
	const what = isPrivate ? 'private data' : 'this';
	const sources = asking.join(', ');
	// What is already allowed is named too: the question is about the output, which mixes them.
	const mixedWith = allowed.length > 0 ? `, mixed with ${allowed.join(', ')}, which it may already read` : '';
	const offMachine = isPrivate && agent.model === 'external' ? ' Its model runs off this machine, so reading it sends it there.' : '';
	const choices: Choice[] = [{ id: 'once', label: 'once' }];
	// With no record, nothing says what an "always" would cover.
	if (!asking.includes(NO_RECORD)) {
		choices.push({ id: 'always', label: `always, from ${sources}` });
	}
	choices.push({ id: 'no', label: 'no' });
	return {
		text: `${agent.name} wants to read ${what} from ${sources}${mixedWith}.${offMachine}`,
		choices,
		// Reading changes nothing, so a spoken answer may settle it.
		voice: true,
	};
}

/** Covers these sources only: a grant for one never reaches another. */
function allowAlways(ui: GateUi, agent: Agent, sources: string[]) {
	for (const source of sources) {
		agent.rules.set(source, 'read', 'allow');
	}
	const undo = sources.map((source) => `/reset @${agent.name} caps/${source}`).join('; ');
	ui.say(`${agent.name} may now read from ${sources.join(', ')} without asking. Undo with: ${undo}`);
}
