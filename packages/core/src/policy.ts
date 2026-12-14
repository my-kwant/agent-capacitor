import type { SubjectRules, Table } from './store.ts';
import type { Effect } from './define.ts';
import type { CatalogueEntry } from './registry.ts';
import { NOTHING_HELD, type Held } from './taint.ts';

// What an agent may do without asking, decided in one place.
//
// The flow of a decision, for one agent, one capability (or projection) and
// one action:
//   1. A floor on the capability: a destructive change, or one marked
//      `approval: "always"`, asks at least, whatever else says allow.
//   2. An override for this agent and this capability: what the user
//      answered "always" to, or set with `/deny @<agent> read caps/<group>/<name>` and the like.
//   3. The agent's own rule for that kind of capability.
// Derived data takes the strictest answer across everything it came from.
//
// Sending is the third action: private data going to a capability that
// leaves the network. Whether a call is a send depends on what the run and
// the conversation hold, which the runtime knows; what to do about it is
// decided here. It asks at least: it can be denied, never allowed outright.

export type Rule = 'allow' | 'ask' | 'deny';
export type Policy = { read: Rule; readSensitive: Rule; mutating: 'allow' | 'ask'; send: 'ask' | 'deny' };
export const DEFAULT_POLICY: Policy = { read: 'allow', readSensitive: 'ask', mutating: 'ask', send: 'ask' };

/** An agent as the store keeps it. In the app it is an `Agent` (agents.ts), which the registry makes from this. */
export type AgentRecord = { name: string; groups: string[]; policy: Policy };

/**
 * Who a run is for. The gate asks a principal these questions and nothing
 * else, so it never needs to know whether it is the user or an agent.
 */
export interface Principal {
	/** How it is named to the user. */
	readonly name: string;
	/** Whether it can use this capability at all. */
	reaches(cap: CatalogueEntry): boolean;
	/** What it may do with the named capability or projection without asking. */
	ruleFor(subjectName: string, action: Action): Rule;
	/** What it already holds before a run starts: for an agent, its conversation. */
	readonly holds: Held;
	/** Where an "always" answer is kept. Undefined for one that has nowhere to keep it, so it is never offered. */
	readonly rules: CapabilityRules | undefined;
}

/**
 * The user, who reaches every capability and reads anything. Starting a
 * change or sending private data out still asks: a mistyped command mustn't
 * restart anything. Named "root", as a shell names it.
 */
export const USER: Principal = {
	name: 'root',
	reaches: () => true,
	ruleFor: (_subjectName, action) => (action === 'read' ? 'allow' : 'ask'),
	holds: NOTHING_HELD,
	rules: undefined,
};

/**
 * Reading a run's output; starting a capability that changes something or
 * always asks; or sending private data to a capability that leaves the network.
 */
export type Action = 'read' | 'change' | 'send';

export const ACTIONS: readonly Action[] = ['read', 'change', 'send'];

/** What decides about one capability, or one projection of it ("<cap>#<projection>"). */
export type Subject = { name: string; sensitive: boolean; effect: Effect; approval: 'policy' | 'always' };

const STRICTNESS: Record<Rule, number> = { allow: 0, ask: 1, deny: 2 };

export function strictest(rules: readonly Rule[]): Rule {
	let result: Rule = 'allow';
	for (const rule of rules) {
		if (STRICTNESS[rule] > STRICTNESS[result]) {
			result = rule;
		}
	}
	return result;
}

/** Whether starting `subject` needs a decision at all: it changes something, or always asks. */
export function isGated(subject: Subject): boolean {
	return subject.effect !== 'none' || subject.approval === 'always';
}

/** Whether `subject` asks before every run, so "always" is never offered for it. */
export function hasFloor(subject: Subject): boolean {
	return subject.effect === 'destructive' || subject.approval === 'always';
}

/**
 * One agent's rules for single capabilities: what the user answered "always"
 * to, or set by command. They come before the agent's own policy.
 */
export class CapabilityRules {
	/** Kept in a table of the store, one record of rules per agent. */
	constructor(
		private readonly byAgent: Table<SubjectRules>,
		private readonly agentName: string,
	) { }

	private get subjects(): SubjectRules {
		return this.byAgent.get(this.agentName) ?? {};
	}

	get(subjectName: string, action: Action): Rule | undefined {
		return this.subjects[subjectName]?.[action];
	}

	/** Sets a rule, or removes it when `rule` is undefined. */
	set(subjectName: string, action: Action, rule: Rule | undefined) {
		const subjects: SubjectRules = { ...this.subjects };
		const rules = { ...subjects[subjectName] };
		if (rule === undefined) {
			delete rules[action];
		} else {
			rules[action] = rule;
		}
		if (Object.keys(rules).length === 0) {
			delete subjects[subjectName];
		} else {
			subjects[subjectName] = rules;
		}
		this.byAgent.set(this.agentName, subjects);
	}

	/** Removes every rule for `action`: setting one of the agent's own rules starts it over. */
	clear(action: Action) {
		for (const subjectName of Object.keys(this.subjects)) {
			this.set(subjectName, action, undefined);
		}
	}

	/** Removes every rule set for one capability or projection. */
	reset(subjectName: string) {
		for (const action of ACTIONS) {
			this.set(subjectName, action, undefined);
		}
	}

	/** Every rule, sorted, for listing. */
	list(): { subject: string; action: Action; rule: Rule }[] {
		const rows: { subject: string; action: Action; rule: Rule }[] = [];
		for (const [subject, rules] of Object.entries(this.subjects)) {
			for (const action of ACTIONS) {
				const rule = rules[action];
				if (rule) {
					rows.push({ subject, action, rule });
				}
			}
		}
		return rows.sort((a, b) => a.subject.localeCompare(b.subject) || a.action.localeCompare(b.action));
	}
}

/**
 * What an agent with `policy` may do with `subject` without asking.
 * `override`: its rule for this one capability, if it has one. Pure.
 */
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
