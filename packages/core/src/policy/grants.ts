import { parseCapabilityRef } from '../capability/target.ts';
import { hasFloor, type Subject } from './decide.ts';
import { NO_RECORD, type Labels, type Source } from './labels.ts';

// What the user allows ahead, for calls made with nobody there. A grant only
// ever settles an "ask": a "deny" still holds.

/** One call that needs no answer: to `cap`, with nothing held that counts for `action` but what `sources` names. */
export type Grant = {
	/** "<group>/<name>" */
	readonly cap: string;
	readonly action: GrantedAction;
	/** For a send, the private data that may go. For a change, the outside text that could have asked for it. */
	readonly sources: readonly Source[];
};

export type GrantedAction = 'send' | 'change';

/** The grant that would cover calling `subject` while holding `holds`, or undefined where each call has to ask. */
export function grantFor(subject: Subject, action: GrantedAction, holds: Labels): Grant | undefined {
	const sources = sourcesThatCount(action, holds);
	// With no record, nothing says what it would cover.
	if (hasFloor(subject) || sources.includes(NO_RECORD)) {
		return undefined;
	}
	const named = sources.filter((source) => !isProjectionOfOne(source, sources));
	return { cap: subject.name, action, sources: named.sort() };
}

/** Whether one of `grants` covers the call. Anything held that its question didn't name makes it ask. */
export function isGranted(grants: readonly Grant[], subject: Subject, action: GrantedAction, holds: Labels): boolean {
	if (hasFloor(subject)) {
		return false;
	}
	const held = sourcesThatCount(action, holds);
	return grants.some((grant) => {
		const isThisCall = grant.cap === subject.name && grant.action === action;
		return isThisCall && held.every((source) => grant.sources.includes(source) || isProjectionOfOne(source, grant.sources));
	});
}

function sourcesThatCount(action: GrantedAction, holds: Labels): Source[] {
	const counts = [...holds.bySource].filter(([, labels]) => (action === 'send' ? labels.sensitive : labels.untrusted));
	return counts.map(([source]) => source);
}

/** A projection is made from its capability's output, so naming the capability names it too. Not the other way round. */
function isProjectionOfOne(source: Source, sources: readonly Source[]): boolean {
	const { cap, projection } = parseCapabilityRef(source);
	return projection !== undefined && sources.includes(cap);
}
