import { targetLabel } from '../capability/target.ts';
import type { CatalogueEntry } from '../capability/catalogue.ts';
import type { Grant } from '../policy/grants.ts';
import type { Labels } from '../policy/labels.ts';
import type { Principal } from '../policy/principal.ts';
import type { Kept } from '../programs/programs.ts';
import type { Receiver, Verdict } from '../runs/receiver.ts';
import type { Choice } from '../runs/ui.ts';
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
	/** `grants`: what the user allowed ahead with the same answer. */
	start: (attachment: Attachment, labels: Labels, grants: readonly Grant[]) => Started;
};

/** Attaching always asks: it goes on after the conversation has moved on. */
export function triggerReceiver<Started>({ who, caps, start }: TriggerRequest<Started>): Receiver<Attachment, Started> {
	let granted: readonly Grant[] = [];
	const mayAttach = (attachment: Attachment, labels: Labels) => {
		const foreseen = foresee(who, caps, attachment.trigger, attachment.program, labels);
		return askToAttach(attachment, foreseen, (grants) => (granted = grants));
	};
	return { checks: [mayAttach], receive: (attachment, labels) => start(attachment, labels, granted) };
}

function askToAttach(attachment: Attachment, foreseen: Foreseen[], allow: (grants: Grant[]) => void): Verdict {
	const { agent, trigger, program, keep } = attachment;
	const grants = foreseen.flatMap((each) => each.grants);
	const meanwhile = keep === 'all'
		? `Values that arrive during a run wait their turn, up to ${MAX_WAITING}.`
		: 'Values that arrive during a run are skipped.';
	const lines = [
		`${agent} wants to keep this going until it is detached or a-jit restarts: each time ${targetLabel(trigger.name)} gives a value, run ${targetLabel(program.name)}.`,
		...[trigger, program].flatMap(callsLine),
		meanwhile,
		...waitingLines(foreseen),
		...grantLines(foreseen),
	];
	const question = { text: lines.join('\n'), detail: detailOf(attachment), voice: false };
	const refusal = 'The user declined to attach it.';
	if (grants.length === 0) {
		return { rule: 'ask', question: { ...question, choices: [ATTACH, NO] }, refusal };
	}
	const always = () => {
		allow(grants);
		return `${targetLabel(program.name)} may make the calls you allowed without asking, until it is detached. See: /triggers`;
	};
	return { rule: 'ask', question: { ...question, choices: [ATTACH_AND_ASK, ATTACH_AND_ALLOW, NO] }, refusal, always };
}

const ATTACH: Choice = { id: 'once', label: 'attach' };
const ATTACH_AND_ASK: Choice = { id: 'once', label: 'attach, and ask me each time' };
const ATTACH_AND_ALLOW: Choice = { id: 'always', label: 'attach, and allow these ahead' };
const NO: Choice = { id: 'no', label: 'no' };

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

/** Exactly what allowing them ahead would cover, and what asks even then. */
function grantLines(foreseen: Foreseen[]): string[] {
	const grants = foreseen.flatMap((each) => each.grants);
	if (grants.length === 0) {
		return [];
	}
	const neverAllowed = foreseen.filter((each) => each.grants.length === 0).map(({ cap }) => `caps/${cap}`);
	return [
		'You can allow these ahead, until it is detached. You would not see what each call sends or changes:',
		...grants.map((grant) => `- ${grantText(grant)}`),
		`Anything else that has to ask still pauses it${neverAllowed.length > 0 ? `, such as ${neverAllowed.join(', ')}` : ''}.`,
	];
}

/** What one grant allows, as the user reads it. */
export function grantText({ cap, action, sources }: Grant): string {
	const from = sources.map((source) => `caps/${source}`).join(', ');
	if (action === 'send') {
		return `send what may come from private data in ${from} to caps/${cap}, off your network`;
	}
	if (sources.length === 0) {
		return `make changes with caps/${cap}`;
	}
	return `make changes with caps/${cap}, even after outside text from ${from} that could ask for it`;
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
