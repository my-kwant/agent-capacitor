import { parseCapabilityRef } from '../capability/target.ts';
import type { CatalogueEntry } from '../capability/catalogue.ts';
import { ruleToChange, ruleToSend, subjectOf, type Subject } from '../policy/decide.ts';
import { grantFor, type Grant, type GrantedAction } from '../policy/grants.ts';
import { Labels } from '../policy/labels.ts';
import type { Principal } from '../policy/principal.ts';
import type { Kept } from '../programs/programs.ts';

// Which calls of an attachment will need approval, as far as can be told before
// it runs: from what its programs import, and the rules as they are now.

/** When a call to one capability will ask. */
export type Foreseen = {
	cap: string;
	/** `after`: the capabilities whose output, once read, makes it ask. */
	when: { kind: 'always' } | { kind: 'after-reading'; after: string[] };
	/** What would have to be allowed for it never to ask. Empty: it can't be allowed ahead. */
	grants: Grant[];
};

type Caps = ReadonlyMap<string, CatalogueEntry>;

/** Every capability it can call, as "<group>/<name>". */
export function capabilitiesOf(kept: Kept): string[] {
	return kept.kind === 'program' ? kept.bundle.capabilities : [capNameOf(kept.name)];
}

/** What it was made from. A capability comes from its developer, so from nothing. */
export function labelsOf(kept: Kept): Labels {
	return kept.kind === 'program' ? kept.bundle.labels : Labels.none;
}

/** `holds`: what the agent held when attaching. The trigger's reads count for the program it starts, and not the other way round. */
export function foresee(who: Principal, caps: Caps, trigger: Kept, program: Kept, holds: Labels): Foreseen[] {
	const triggerHolds = holds.plus(labelsOf(trigger));
	const triggerMayRead = readsOf(caps, trigger);
	const fromTrigger = capabilitiesOf(trigger).map((cap) => foreseeCall(who, caps, cap, triggerHolds, triggerMayRead));

	const programHolds = triggerHolds.plus(labelsOf(program));
	const programMayRead = triggerMayRead.plus(readsOf(caps, program));
	const fromProgram = capabilitiesOf(program).map((cap) => foreseeCall(who, caps, cap, programHolds, programMayRead));

	// The program's come first: where both call one, the program holds at least as much.
	const byCap = new Map<string, Foreseen>();
	for (const foreseen of [...fromProgram, ...fromTrigger]) {
		if (foreseen && !byCap.has(foreseen.cap)) {
			byCap.set(foreseen.cap, foreseen);
		}
	}
	return [...byCap.values()];
}

/** `holds`: what it certainly holds. `mayRead`: what it could have read by then. */
function foreseeCall(who: Principal, caps: Caps, capName: string, holds: Labels, mayRead: Labels): Foreseen | undefined {
	const cap = caps.get(capName);
	const subject = subjectOf(caps, capName);
	if (!cap || !subject) {
		return undefined;
	}
	const sends = (labels: Labels) => ruleToSend(who, cap, labels) === 'ask';
	const changes = (labels: Labels) => ruleToChange(who, subject, labels).rule === 'ask';
	const grants = grantsNeeded(subject, holds.plus(mayRead), { sends, changes });
	if (sends(holds) || changes(holds)) {
		return { cap: capName, when: { kind: 'always' }, grants };
	}

	const after = new Set<string>();
	for (const [source, labels] of mayRead.bySource) {
		const read = holds.plus(Labels.of(source, labels));
		if (sends(read) || changes(read)) {
			after.add(capNameOf(source));
		}
	}
	return after.size > 0 ? { cap: capName, when: { kind: 'after-reading', after: [...after] }, grants } : undefined;
}

type Asks = Record<'sends' | 'changes', (labels: Labels) => boolean>;

/** `couldHold`: the most it could hold. All of them or none, since one left out would still ask. */
function grantsNeeded(subject: Subject, couldHold: Labels, { sends, changes }: Asks): Grant[] {
	const actions: GrantedAction[] = [];
	if (sends(couldHold)) {
		actions.push('send');
	}
	if (changes(couldHold)) {
		actions.push('change');
	}
	const grants = actions.map((action) => grantFor(subject, action, couldHold));
	return grants.every((grant) => grant !== undefined) ? grants : [];
}

/** Everything its imports could give it. Which projections it uses isn't known, so each counts. */
function readsOf(caps: Caps, kept: Kept): Labels {
	let reads = Labels.none;
	for (const name of capabilitiesOf(kept)) {
		const cap = caps.get(name);
		if (!cap || cap.gives === 'none') {
			continue;
		}
		reads = reads.plus(Labels.ofRead(cap, { cap: name }));
		for (const projection of Object.keys(cap.projections)) {
			reads = reads.plus(Labels.ofRead(cap, { cap: name, projection }));
		}
	}
	return reads;
}

function capNameOf(target: string): string {
	return parseCapabilityRef(target.replace(/^caps\//, '')).cap;
}
