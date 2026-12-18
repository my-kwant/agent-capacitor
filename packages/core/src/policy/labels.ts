import type { CatalogueEntry } from '../capability/catalogue.ts';
import { capabilityRefText, type CapabilityRef } from '../capability/target.ts';

/** The source of a program with no record. Not a capability's name, so no rule set for one covers it. */
export const NO_RECORD = 'a program with no record';

/**
 * The source of whatever an open agent's harness has read: nothing a-jit gave
 * it. Not a capability's name, so no rule set for one covers it.
 */
export const ITS_HARNESS = 'its own harness';

/** "<group>/<name>[#<projection>]", `NO_RECORD` or `ITS_HARNESS`. */
export type Source = string;

/** A source as the user reads it. */
export function sourceText(source: Source): string {
	return source === NO_RECORD || source === ITS_HARNESS ? source : `caps/${source}`;
}

export type SourceLabels = {
	/** Private data. */
	readonly sensitive: boolean;
	/** Outside text, which could carry instructions. */
	readonly untrusted: boolean;
};

const NEITHER: SourceLabels = { sensitive: false, untrusted: false };

/**
 * What something is derived from: each source, and what it is labelled. It never
 * changes, and combining two gives a third, so whoever holds one keeps it
 * whatever happens to the others.
 */
export class Labels {
	static readonly none = new Labels([]);
	/** For what could have come from anywhere. */
	static readonly unknown = Labels.of(NO_RECORD, { sensitive: true, untrusted: true });
	/** What an open agent holds before it has run anything: outside text, since its harness may have read any. */
	static readonly fromHarness = Labels.of(ITS_HARNESS, { untrusted: true });

	/** A source with neither label is kept: a rule can still deny it. */
	readonly bySource: ReadonlyMap<Source, SourceLabels>;

	constructor(bySource: Iterable<readonly [Source, SourceLabels]>) {
		this.bySource = new Map(bySource);
	}

	/** One source. A label not given is false. */
	static of(source: Source, labels: Partial<SourceLabels> = {}): Labels {
		return new Labels([[source, { ...NEITHER, ...labels }]]);
	}

	/** What reading a capability, or one projection of it, gives. */
	static ofRead(cap: CatalogueEntry, ref: CapabilityRef): Labels {
		return Labels.of(capabilityRefText(ref), labelsOfRead(cap, ref.projection));
	}

	/** Whether any source is private. */
	get sensitive(): boolean {
		return [...this.bySource.values()].some((labels) => labels.sensitive);
	}

	/** Whether any source is outside text. */
	get untrusted(): boolean {
		return [...this.bySource.values()].some((labels) => labels.untrusted);
	}

	get sources(): Source[] {
		return [...this.bySource.keys()];
	}

	plus(other: Labels): Labels {
		const combined = new Map(this.bySource);
		for (const [source, labels] of other.bySource) {
			const held = combined.get(source) ?? NEITHER;
			combined.set(source, {
				sensitive: held.sensitive || labels.sensitive,
				untrusted: held.untrusted || labels.untrusted,
			});
		}
		return new Labels(combined);
	}

	/** Whether everything in `other` is in this one already. */
	covers(other: Labels): boolean {
		return [...other.bySource].every(([source, labels]) => {
			const held = this.bySource.get(source);
			if (!held) {
				return false;
			}
			return (held.sensitive || !labels.sensitive) && (held.untrusted || !labels.untrusted);
		});
	}
}

/** A projection is as private as it says, but outside text stays outside text. */
function labelsOfRead(cap: CatalogueEntry, projection: string | undefined): SourceLabels {
	const sensitive = projection === undefined ? cap.capability.sensitive : cap.projections[projection]?.sensitive;
	return { sensitive: sensitive === true, untrusted: cap.capability.untrusted === true };
}
