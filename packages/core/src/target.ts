// How things are named, parsed and written in one place.
//
// A capability is "<group>/<name>", and one projection of it
// "<group>/<name>#<projection>": the text that policy rules and taint are
// keyed by, and that a program's stub passes to the host. Where a name could
// also be a program's (run_program, show_view, the shell), a capability takes
// the "caps/" prefix, as a program imports it; anything else is a program.

export const CAPS_PREFIX = 'caps/';

/** A capability, or one projection of it. */
export type CapabilityRef = { cap: string; projection?: string };

/** What a sink can be pointed at: a capability (or projection), or a program by name. */
export type Target = ({ kind: 'capability' } & CapabilityRef) | { kind: 'program'; name: string };

/** Reads "<group>/<name>" or "<group>/<name>#<projection>". */
export function parseCapabilityRef(text: string): CapabilityRef {
	const [cap = '', projection] = text.split('#');
	return projection === undefined ? { cap } : { cap, projection };
}

/** Writes a capability or projection as rules and taint name it. */
export function capabilityRefText({ cap, projection }: CapabilityRef): string {
	return projection === undefined ? cap : `${cap}#${projection}`;
}

/** The capability or projection a "caps/…" word names, without the prefix; undefined for any other word. */
export function withoutCapsPrefix(word: string | undefined): string | undefined {
	if (!word?.startsWith(CAPS_PREFIX)) {
		return undefined;
	}
	return word.slice(CAPS_PREFIX.length);
}

/** Reads a target: "caps/<group>/<name>[#<projection>]" is a capability, anything else a program's name. */
export function parseTarget(text: string): Target {
	const capability = withoutCapsPrefix(text);
	if (capability === undefined) {
		return { kind: 'program', name: text };
	}
	return { kind: 'capability', ...parseCapabilityRef(capability) };
}

/** How a target is named to the user: a capability as itself, a program as its file. */
export function targetLabel(text: string): string {
	if (parseTarget(text).kind === 'capability') {
		return text;
	}
	return `~/${text}.ts`;
}
