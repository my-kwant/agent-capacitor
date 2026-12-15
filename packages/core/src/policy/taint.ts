import type { CatalogueEntry } from '../capability/catalogue.ts';
import { capabilityRefText, type CapabilityRef } from '../capability/target.ts';

/** `sensitive`: private data. `untrusted`: outside text, which could carry instructions. */
export type Label = 'sensitive' | 'untrusted';

/** What data is derived from. Sources are "<group>/<name>[#<projection>]". */
export type Held = { readonly labels: ReadonlySet<Label>; readonly sources: ReadonlySet<string> };

export const NOTHING_HELD: Held = { labels: new Set(), sources: new Set() };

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

export function merged(first: Held, second: Held): Held {
	return {
		labels: new Set([...first.labels, ...second.labels]),
		sources: new Set([...first.sources, ...second.sources]),
	};
}
