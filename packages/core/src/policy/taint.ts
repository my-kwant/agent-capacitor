import type { CatalogueEntry } from '../capability/catalogue.ts';
import { capabilityRefText, type CapabilityRef } from '../capability/target.ts';

/** `sensitive`: private data. `untrusted`: outside text, which could carry instructions. */
export type Label = 'sensitive' | 'untrusted';

/** What data is derived from. Sources are "<group>/<name>[#<projection>]", or `NO_RECORD`. */
export type Held = { readonly labels: ReadonlySet<Label>; readonly sources: ReadonlySet<string> };

export const NOTHING_HELD: Held = { labels: new Set(), sources: new Set() };
/** The source of a program with no record. Not a capability's name, so no rule set for one covers it. */
export const NO_RECORD = 'a program with no record';
/** For what could have come from anywhere. */
export const UNKNOWN_HELD: Held = { labels: new Set(['sensitive', 'untrusted']), sources: new Set([NO_RECORD]) };

/** What one run holds, filled in as it reads. `declined`: the gate's refusals, safe to show any agent. */
export type Taint = { labels: Set<Label>; sources: Set<string>; declined: string[] };

export function newTaint(): Taint {
	return { labels: new Set(), sources: new Set(), declined: [] };
}

/** A projection is as private as it says, but outside text stays outside text. */
export function labelsOfRead(cap: CatalogueEntry, projection?: string): Label[] {
	const labels: Label[] = [];
	if (cap.capability.untrusted) {
		labels.push('untrusted');
	}
	const sensitive = projection === undefined ? cap.capability.sensitive : cap.projections[projection]?.sensitive;
	if (sensitive) {
		labels.push('sensitive');
	}
	return labels;
}

export function recordRead(taint: Taint, cap: CatalogueEntry, ref: CapabilityRef) {
	taint.sources.add(capabilityRefText(ref));
	for (const label of labelsOfRead(cap, ref.projection)) {
		taint.labels.add(label);
	}
}

/** A run starts out with what its program was written from. */
export function recordHeld(taint: Taint, held: Held) {
	for (const label of held.labels) {
		taint.labels.add(label);
	}
	for (const source of held.sources) {
		taint.sources.add(source);
	}
}

/** Whether `holder` already holds everything in `held`. */
export function holdsAll(holder: Held, held: Held): boolean {
	return held.labels.isSubsetOf(holder.labels) && held.sources.isSubsetOf(holder.sources);
}

export function merged(first: Held, second: Held): Held {
	return {
		labels: new Set([...first.labels, ...second.labels]),
		sources: new Set([...first.sources, ...second.sources]),
	};
}
