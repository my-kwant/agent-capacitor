// How things are named. README.md has the forms.

export const CAPS_PREFIX = 'caps/';

export type CapabilityRef = { cap: string; projection?: string };

export type Target = ({ kind: 'capability' } & CapabilityRef) | { kind: 'program'; name: string };

/** Reads "<group>/<name>" or "<group>/<name>#<projection>". */
export function parseCapabilityRef(text: string): CapabilityRef {
	const [cap = '', projection] = text.split('#');
	return projection === undefined ? { cap } : { cap, projection };
}

/** The text rules and labels are keyed by. */
export function capabilityRefText({ cap, projection }: CapabilityRef): string {
	return projection === undefined ? cap : `${cap}#${projection}`;
}

/**
 * What an agent's own program makes of a capability, once the user let it be read:
 * "<group>/<name>#~<program>". No developer's projection can start with "~".
 */
export function declassifierRefText(cap: string, program: string): string {
	return capabilityRefText({ cap, projection: `~${program}` });
}

export function isDeclassifierRef({ projection }: CapabilityRef): boolean {
	return projection?.startsWith('~') === true;
}

/** Undefined for a word that doesn't start with "caps/". */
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

/** How the user sees it: a capability as itself, a program as its file. */
export function targetLabel(text: string): string {
	if (parseTarget(text).kind === 'capability') {
		return text;
	}
	return `~/${text}.ts`;
}
