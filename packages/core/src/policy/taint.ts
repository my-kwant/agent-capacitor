import type { CatalogueEntry } from '../capability/catalogue.ts';
import { capabilityRefText, type CapabilityRef } from '../capability/target.ts';

/** `sensitive`: private data. `untrusted`: outside text, which could carry instructions. */
export type Label = 'sensitive' | 'untrusted';

/** The source of a program with no record. Not a capability's name, so no rule set for one covers it. */
export const NO_RECORD = 'a program with no record';

/**
 * What something is derived from. It never changes, and combining two gives a
 * third, so whoever holds one keeps it whatever happens to the others.
 */
export class Taint {
	static readonly none = new Taint([], []);
	/** For what could have come from anywhere. */
	static readonly unknown = new Taint(['sensitive', 'untrusted'], [NO_RECORD]);

	readonly labels: ReadonlySet<Label>;
	/** Each is "<group>/<name>[#<projection>]", or `NO_RECORD`. */
	readonly sources: ReadonlySet<string>;

	constructor(labels: Iterable<Label>, sources: Iterable<string>) {
		this.labels = new Set(labels);
		this.sources = new Set(sources);
	}

	/** What reading a capability, or one projection of it, gives. */
	static ofRead(cap: CatalogueEntry, ref: CapabilityRef): Taint {
		return new Taint(labelsOfRead(cap, ref.projection), [capabilityRefText(ref)]);
	}

	plus(other: Taint): Taint {
		return new Taint([...this.labels, ...other.labels], [...this.sources, ...other.sources]);
	}

	/** Whether everything in `other` is in this one already. */
	covers(other: Taint): boolean {
		return other.labels.isSubsetOf(this.labels) && other.sources.isSubsetOf(this.sources);
	}
}

/** A projection is as private as it says, but outside text stays outside text. */
function labelsOfRead(cap: CatalogueEntry, projection: string | undefined): Label[] {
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
