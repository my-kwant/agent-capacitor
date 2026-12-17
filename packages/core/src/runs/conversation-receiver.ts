import type { Agent } from '../agents/agents.ts';
import { NO_RECORD, type Labels } from '../policy/labels.ts';
import type { Receiver, Verdict } from './receiver.ts';
import type { Approval, Choice } from './ui.ts';

/** Whether `agent` may read output derived from what `labels` names without the user being asked. A run that read nothing is readable. */
export function readable(agent: Agent, labels: Labels): boolean {
	return agent.readRule(labels) === 'allow';
}

/** An agent's conversation, and so its model. It gives back what it was handed, so nothing reaches the agent without its labels being kept. */
export function conversationReceiver<Item>(agent: Agent): Receiver<Item, Item> {
	return {
		checks: [(_item, labels) => mayRead(agent, labels)],
		receive: (item, labels) => {
			agent.conversation.receive(labels);
			return item;
		},
	};
}

function mayRead(agent: Agent, labels: Labels): Verdict {
	const refusal = `${agent.name} may not read it.`;
	const rule = agent.readRule(labels);
	if (rule === 'allow') {
		return { rule };
	}
	if (rule === 'deny') {
		return { rule, refusal };
	}
	const rules = agent.readRules(labels);
	const asking = rules.filter((source) => source.rule === 'ask').map(({ source }) => source);
	const allowed = rules.filter((source) => source.rule === 'allow').map(({ source }) => source);
	const question = readQuestion(agent, labels, asking, allowed);
	if (!canKeepAlways(asking)) {
		return { rule, question, refusal };
	}
	return { rule, question, refusal, always: () => allowAlways(agent, asking) };
}

/** With no record, nothing says what an "always" would cover. */
function canKeepAlways(asking: string[]): boolean {
	return !asking.includes(NO_RECORD);
}

function readQuestion(agent: Agent, labels: Labels, asking: string[], allowed: string[]): Approval {
	const what = labels.sensitive ? 'private data' : 'this';
	const sources = asking.join(', ');
	// What is already allowed is named too: the question is about the output, which mixes them.
	const mixedWith = allowed.length > 0 ? `, mixed with ${allowed.join(', ')}, which it may already read` : '';
	const offMachine = labels.sensitive && agent.model === 'external' ? ' Its model runs off this machine, so reading it sends it there.' : '';
	const choices: Choice[] = [{ id: 'once', label: 'once' }];
	if (canKeepAlways(asking)) {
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
function allowAlways(agent: Agent, sources: string[]): string {
	for (const source of sources) {
		agent.rules.set(source, 'read', 'allow');
	}
	const undo = sources.map((source) => `/reset @${agent.name} caps/${source}`).join('; ');
	return `${agent.name} may now read from ${sources.join(', ')} without asking. Undo with: ${undo}`;
}
