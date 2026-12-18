import type { Effect } from '../capability/define.ts';
import type { CatalogueEntry } from '../capability/catalogue.ts';
import { isDeclassifierRef, parseCapabilityRef } from '../capability/target.ts';
import type { Principal } from './principal.ts';
import { strictest, type Action, type Rule } from './rule.ts';
import type { Labels } from './labels.ts';

// Every policy decision, as pure functions. README.md has the rules in one table.

/** An agent's own rules, used where no rule is set for the one capability. */
export type Policy = { read: Rule; readSensitive: Rule; mutating: 'allow' | 'ask'; send: 'ask' | 'deny' };
export const DEFAULT_POLICY: Policy = { read: 'allow', readSensitive: 'ask', mutating: 'ask', send: 'ask' };

/** A capability or projection, as far as policy cares. */
export type Subject = { name: string; sensitive: boolean; effect: Effect; approval: 'policy' | 'always' };

/** The subject "<group>/<name>[#<projection>]" names, or undefined if the catalogue has none. */
export function subjectOf(caps: ReadonlyMap<string, CatalogueEntry>, name: string): Subject | undefined {
	const ref = parseCapabilityRef(name);
	const { projection } = ref;
	const cap = caps.get(ref.cap);
	if (!cap) {
		return undefined;
	}
	const { effect, approval } = cap.capability;
	if (isDeclassifierRef(ref)) {
		// Only the user's yes gives a label this name.
		return { name, sensitive: false, effect, approval };
	}
	const sensitive = projection === undefined ? cap.capability.sensitive : cap.projections[projection]?.sensitive;
	if (sensitive === undefined) {
		return undefined;
	}
	return { name, sensitive, effect, approval };
}

/** Whether starting it needs a decision at all. */
function isGated(subject: Subject): boolean {
	return subject.effect !== 'none' || subject.approval === 'always';
}

/** Whether it asks before every run, whatever the rules say. */
export function hasFloor(subject: Subject): boolean {
	return subject.effect === 'destructive' || subject.approval === 'always';
}

/** What an agent with `policy` may do. `override` is its rule for this one capability, if set. */
export function decide(policy: Policy, subject: Subject, action: Action, override: Rule | undefined): Rule {
	if (action === 'read') {
		return override ?? (subject.sensitive ? policy.readSensitive : policy.read);
	}
	if (action === 'send') {
		return strictest([override ?? policy.send, 'ask']);
	}
	if (!isGated(subject)) {
		return 'allow';
	}
	const ownRule: Rule = subject.effect === 'mutating' ? policy.mutating : 'ask';
	const rule = override ?? ownRule;
	if (hasFloor(subject)) {
		return strictest([rule, 'ask']);
	}
	return rule;
}

/** A source as judged within `labels`: mixed with private data, it counts as private too. */
export function judgedWithin(labels: Labels, subject: Subject): Subject {
	return labels.sensitive ? { ...subject, sensitive: true } : subject;
}

/** Flow rule 1: holding private data, a call that leaves the network asks at least. */
export function ruleToSend(who: Principal, cap: CatalogueEntry, holds: Labels): Rule {
	const isSend = cap.capability.external && holds.sensitive;
	if (!isSend) {
		return 'allow';
	}
	return strictest([who.ruleFor(cap.name, 'send'), 'ask']);
}

/** `afterOutsideText`: outside text could have asked for this. `offerAlways`: an "always" could be kept, and would be followed. */
export type ChangeRule = { rule: Rule; afterOutsideText: boolean; offerAlways: boolean };

/** Flow rule 2: holding outside text, a change asks at least. */
export function ruleToChange(who: Principal, subject: Subject, holds: Labels): ChangeRule {
	if (!isGated(subject)) {
		return { rule: 'allow', afterOutsideText: false, offerAlways: false };
	}
	const afterOutsideText = subject.effect !== 'none' && holds.untrusted;
	const ownRule = who.ruleFor(subject.name, 'change');
	return {
		rule: afterOutsideText ? strictest([ownRule, 'ask']) : ownRule,
		afterOutsideText,
		offerAlways: who.rules !== undefined && !hasFloor(subject) && !afterOutsideText,
	};
}
