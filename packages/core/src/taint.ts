import type { CatalogueEntry } from './registry.ts';
import { capabilityRefText, type CapabilityRef } from './target.ts';

// What data is derived from, for deciding where it may go. One shape serves
// two holders: a run, which gathers it as it reads capabilities, and an
// agent's conversation, which gathers it as the agent reads runs' output.

/**
 * What output carries. `sensitive`: private data. `untrusted`: outside text,
 * such as mail, news or a web page, which could carry instructions.
 */
export type Label = 'sensitive' | 'untrusted';

/**
 * What something is derived from: its labels, and its sources, each a
 * capability or projection as "<group>/<name>[#<projection>]".
 */
export type Held = { readonly labels: ReadonlySet<Label>; readonly sources: ReadonlySet<string> };

export const NOTHING_HELD: Held = { labels: new Set(), sources: new Set() };

/**
 * What one run holds, filled in as it reads. `declined`: refusals the gate
 * wrote, safe to show any agent. Mutable on purpose: a run gathers it across
 * every capability it calls, and its sink reads it when the run ends.
 */
export type Taint = { labels: Set<Label>; sources: Set<string>; declined: string[] };

export function newTaint(): Taint {
	return { labels: new Set(), sources: new Set(), declined: [] };
}

/**
 * The labels reading a capability, or one projection of it, puts on a run.
 * Outside text stays outside text through a projection. A projection is as
 * private as it says, not as its capability is: one marked not sensitive is
 * readable even where its capability isn't.
 */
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

/** A run read a capability or projection: it now holds that source and its labels. */
export function recordRead(taint: Taint, cap: CatalogueEntry, ref: CapabilityRef) {
	taint.sources.add(capabilityRefText(ref));
	for (const label of labelsOfRead(cap, ref.projection)) {
		taint.labels.add(label);
	}
}

/** What two holders hold together. */
export function merged(first: Held, second: Held): Held {
	return {
		labels: new Set([...first.labels, ...second.labels]),
		sources: new Set([...first.sources, ...second.sources]),
	};
}
