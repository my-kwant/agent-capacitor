import { declassifierRefText } from '../capability/target.ts';
import { Labels, type Source } from './labels.ts';

// Taking "private" off what an agent's own program makes of one source. Only
// the user's yes does it, for one value or ahead of time.

/** What the user lets one agent read from now on, without being asked. */
export type Declassification = {
	/** "<group>/<name>": the one source it clears. */
	readonly source: Source;
	/** The program that reduces it. */
	readonly program: string;
	/** A hash of that program as approved, all it imports, and the schemas on either side. */
	readonly version: string;
	/** The source's input, as JSON. Another one asks again: many inputs, each harmless, can tell a secret (finding 3). */
	readonly input: string;
};

export function isAllowed(allowed: readonly Declassification[], wanted: Declassification): boolean {
	return allowed.some(
		(each) => each.source === wanted.source && each.program === wanted.program && each.version === wanted.version && each.input === wanted.input,
	);
}

/**
 * `read`, with `source` no longer private, under a name that says which program
 * reduced it. Outside text stays outside text, and any other source stays as it was.
 */
export function cleared(read: Labels, source: Source, program: string): Labels {
	return new Labels([...read.bySource].map(([name, labels]) => {
		if (name !== source) {
			return [name, labels] as const;
		}
		return [declassifierRefText(source, program), { ...labels, sensitive: false }] as const;
	}));
}
