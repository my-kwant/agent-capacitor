import { targetLabel } from '../capability/target.ts';
import type { CatalogueEntry } from '../capability/catalogue.ts';
import type { Labels } from '../policy/labels.ts';
import type { Principal } from '../policy/principal.ts';
import type { Kept } from '../programs/programs.ts';
import type { Receiver, Verdict } from '../runs/receiver.ts';
import { capabilitiesOf, foresee, type Foreseen } from './foresee.ts';
import { MAX_WAITING, type Keep } from './turns.ts';

/** What the user approves: these versions, and nothing saved later. */
export type Attachment = {
	agent: string;
	trigger: Kept;
	/** For a trigger that takes one. */
	input?: unknown;
	program: Kept;
	keep: Keep;
};

export type TriggerRequest<Started> = {
	/** Whose rules its calls will follow. */
	who: Principal;
	caps: ReadonlyMap<string, CatalogueEntry>;
	start: (attachment: Attachment, labels: Labels) => Started;
};

/** Attaching always asks: it goes on after the conversation has moved on. */
export function triggerReceiver<Started>({ who, caps, start }: TriggerRequest<Started>): Receiver<Attachment, Started> {
	const mayAttach = (attachment: Attachment, labels: Labels) =>
		askToAttach(attachment, foresee(who, caps, attachment.trigger, attachment.program, labels));
	return { checks: [mayAttach], receive: start };
}

function askToAttach(attachment: Attachment, foreseen: Foreseen[]): Verdict {
	const { agent, trigger, program, keep } = attachment;
	const meanwhile = keep === 'all'
		? `Values that arrive during a run wait their turn, up to ${MAX_WAITING}.`
		: 'Values that arrive during a run are skipped.';
	const lines = [
		`${agent} wants to keep this going until it is detached or a-jit restarts: each time ${targetLabel(trigger.name)} gives a value, run ${targetLabel(program.name)}.`,
		...[trigger, program].flatMap(callsLine),
		meanwhile,
		...waitingLines(foreseen),
	];
	return {
		rule: 'ask',
		question: {
			text: lines.join('\n'),
			detail: detailOf(attachment),
			choices: [{ id: 'once', label: 'attach' }, { id: 'no', label: 'no' }],
			voice: false,
		},
		refusal: 'The user declined to attach it.',
	};
}

/** A capability is named already. */
function callsLine(kept: Kept): string[] {
	if (kept.kind === 'capability') {
		return [];
	}
	const called = capabilitiesOf(kept).map((name) => `caps/${name}`).join(', ') || 'nothing';
	return [`${targetLabel(kept.name)} can call: ${called}.`];
}

/** Which calls will wait for the user, and when. */
function waitingLines(foreseen: Foreseen[]): string[] {
	if (foreseen.length === 0) {
		return ['Under your rules as they are now, none of its calls need your approval.'];
	}
	const lines = foreseen.map(({ cap, when }) => {
		if (when.kind === 'always') {
			return `- caps/${cap}: every time`;
		}
		return `- caps/${cap}: once it has read ${when.after.map((name) => `caps/${name}`).join(' or ')}`;
	});
	return ['It will pause, for up to 24 hours, until you approve these calls:', ...lines];
}

/** The input, then the source of each program as it will run, imports included. */
function detailOf({ trigger, input, program }: Attachment): string {
	const sources = new Map<string, string>();
	for (const kept of [trigger, program]) {
		if (kept.kind === 'program') {
			for (const [name, source] of Object.entries(kept.bundle.sources)) {
				sources.set(name, source);
			}
		}
	}
	const parts = [...sources].map(([name, source]) => `// ~/${name}.ts\n${source.trim()}`);
	if (input !== undefined) {
		parts.unshift(`// given to ${targetLabel(trigger.name)}\n${JSON.stringify(input, null, 2)}`);
	}
	return parts.join('\n\n');
}
