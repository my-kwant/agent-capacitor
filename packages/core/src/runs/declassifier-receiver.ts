import type { Agent } from '../agents/agents.ts';
import { declassifierRefText } from '../capability/target.ts';
import { cleared, type Declassification } from '../policy/declassify.ts';
import type { Labels } from '../policy/labels.ts';
import type { OutputContract } from '../programs/output-contract.ts';
import type { Receiver, Verdict } from './receiver.ts';
import type { Choice } from './ui.ts';

/** One value an agent's program made of private data, checked against what the program declared. */
export type Reduced = {
	output: unknown;
	/** What the user's "always" would allow, and what one from before has to match. */
	declassification: Declassification;
	contract: OutputContract;
	/** The program and all it imports, as it ran. */
	sources: Record<string, string>;
	/** What the program was written from. It stays on the output. */
	authored: Labels;
	/** Outside text could have asked for this. */
	afterOutsideText: boolean;
	/** Whether the agent chose an input. */
	choseInput: boolean;
};

/** Where one source's "private" comes off. It gives back the output with the labels it has then. */
export function declassifierReceiver(agent: Agent): Receiver<Reduced, { output: unknown; labels: Labels }> {
	return {
		checks: [(reduced) => mayClear(agent, reduced)],
		receive: ({ output, declassification, authored }, read) => {
			const { source, program } = declassification;
			return { output, labels: cleared(read, source, program).plus(authored) };
		},
	};
}

/** Why the user's rules rule it out whatever the output is, or undefined. A yes never overrides a "deny". */
export function clearingDenied(agent: Agent, source: string, program: string): string | undefined {
	const isDenied = [source, declassifierRefText(source, program)].some((name) => agent.ruleFor(name, 'read') === 'deny');
	if (!isDenied) {
		return undefined;
	}
	return `${agent.name} may not read anything made from caps/${source}: the user's policy denies it.`;
}

function mayClear(agent: Agent, reduced: Reduced): Verdict {
	const { declassification } = reduced;
	const { source, program } = declassification;
	const denied = clearingDenied(agent, source, program);
	if (denied !== undefined) {
		return { rule: 'deny', refusal: denied };
	}
	if (agent.declassifications.allows(declassification)) {
		return { rule: 'allow' };
	}
	return {
		rule: 'ask',
		question: {
			text: questionText(agent, reduced),
			choices: [ONCE, { id: 'always', label: reduced.choseInput ? 'always, for this version and input' : 'always, for this version' }, NO],
			detail: detailOf(reduced),
			// It takes a label off, so a misheard "yes" mustn't settle it.
			voice: false,
		},
		refusal: 'The user declined.',
		always: () => {
			agent.declassifications.add(declassification);
			return `${agent.name} may now read what ~/${program}.ts makes of caps/${source} without asking. Undo with: /reset @${agent.name} caps/${declassifierRefText(source, program)}`;
		},
	};
}

const ONCE: Choice = { id: 'once', label: 'let this one through' };
const NO: Choice = { id: 'no', label: 'no' };

function questionText(agent: Agent, { declassification, contract, afterOutsideText, choseInput }: Reduced): string {
	const { source, program } = declassification;
	const file = `~/${program}.ts`;
	const lines = [
		`${agent.name} wants to read what its own program ${file} made of private data from caps/${source}. The result is below.`,
		`It would no longer count as private, so ${agent.name} could send it outside your network without asking.`,
	];
	if (agent.model === 'external') {
		lines.push('Its model runs off this machine, so reading it sends it there.');
	}
	if (choseInput) {
		lines.push(`${agent.name} chose the input. Asking again with others can tell it more than any one result does.`);
	}
	if (contract.hasFreeText) {
		lines.push('The result can hold text of any wording, so a later one could carry any of that data.');
	}
	if (afterOutsideText) {
		lines.push(`${agent.name} has read outside text, which could have asked for this.`);
	}
	lines.push('"Always" lets through later results too, whatever the data is by then.');
	return lines.join('\n');
}

/** The result first: it is what the answer is about. */
function detailOf({ output, declassification, contract, sources, choseInput }: Reduced): string {
	const parts = [
		`// the result\n${JSON.stringify(output, null, 2)}`,
		`// what every result has to match\n${contract.source}`,
	];
	if (choseInput) {
		parts.push(`// the input to caps/${declassification.source}\n${declassification.input}`);
	}
	for (const [name, source] of Object.entries(sources)) {
		parts.push(`// ~/${name}.ts\n${source.trim()}`);
	}
	return parts.join('\n\n');
}
