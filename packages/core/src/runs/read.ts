import type { Agent } from '../agents/agents.ts';
import { NO_RECORD, type Labels } from '../policy/labels.ts';
import type { Approval, Choice, GateUi } from './ui.ts';

/** Whether `agent` may read output derived from what `labels` names without the user being asked. A run that read nothing is readable. */
export function readable(agent: Agent, labels: Labels): boolean {
	return agent.readRule(labels) === 'allow';
}

/**
 * Shows an output to the user, and says whether `agent` may have it, asking if
 * the rule says to. What it may have is added to its conversation here, so no
 * sink can hand over output without recording it.
 */
export async function mayRead(ui: GateUi, agent: Agent, value: unknown, labels: Labels, title: string): Promise<boolean> {
	const rule = agent.readRule(labels);
	if (rule === 'allow') {
		ui.show(title, value, agent.name);
		agent.conversation.receive(labels);
		return true;
	}
	const rules = agent.readRules(labels);
	ui.show(title, value);
	if (rule === 'deny') {
		return false;
	}

	const asking = rules.filter((source) => source.rule === 'ask').map(({ source }) => source);
	const allowed = rules.filter((source) => source.rule === 'allow').map(({ source }) => source);
	const answer = await ui.ask(readQuestion(agent, labels, asking, allowed));
	if (answer === 'no') {
		return false;
	}
	if (answer === 'always') {
		allowAlways(ui, agent, asking);
	}
	agent.conversation.receive(labels);
	return true;
}

function readQuestion(agent: Agent, labels: Labels, asking: string[], allowed: string[]): Approval {
	const isPrivate = labels.sensitive;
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
