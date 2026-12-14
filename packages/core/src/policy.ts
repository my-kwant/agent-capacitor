import type { SubjectRules, Table } from './store.ts';
import type { Effect } from './define.ts';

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

export type Agent = { name: string; groups: string[]; policy: Policy };

/**
 * Who a run is for: the user, who may run and read anything, or an agent,
 * checked against its policy. There is no way to name an agent the runtime
 * doesn't hold: an agent object it didn't register reaches nothing.
 */
export type Principal = { kind: 'user' } | { kind: 'agent'; agent: Agent };

export const USER: Principal = { kind: 'user' };

export function asAgent(agent: Agent): Principal {
	return { kind: 'agent', agent };
}

/** How a principal is named to the user: "root" for the user, as the shell does. */
export function principalName(principal: Principal): string {
	return principal.kind === 'user' ? 'root' : principal.agent.name;
}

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

/** Rules set for single capabilities, per agent: they come before the agent's own rules. */
export class Overrides {
	/** Kept in a table of the store, one record of rules per agent. */
	constructor(private readonly byAgent: Table<SubjectRules>) { }

	get(agentName: string, subjectName: string, action: Action): Rule | undefined {
		return this.byAgent.get(agentName)?.[subjectName]?.[action];
	}

	/** Sets an override, or removes it when `rule` is undefined. */
	set(agentName: string, subjectName: string, action: Action, rule: Rule | undefined) {
		const subjects: SubjectRules = { ...this.byAgent.get(agentName) };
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
		this.byAgent.set(agentName, subjects);
	}

	/** Removes every override of `action` for an agent: setting one of its own rules starts it over. */
	clear(agentName: string, action: Action) {
		for (const subjectName of Object.keys(this.byAgent.get(agentName) ?? {})) {
			this.set(agentName, subjectName, action, undefined);
		}
	}

	/** Every override of an agent, sorted, for listing. */
	list(agentName: string): { subject: string; action: Action; rule: Rule }[] {
		const rows: { subject: string; action: Action; rule: Rule }[] = [];
		for (const [subject, rules] of Object.entries(this.byAgent.get(agentName) ?? {})) {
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
 * What `agent` may do with `subject` without asking. Pure: the runtime looks
 * up the subject and the overrides, and acts on the answer.
 */
export function decide(agent: Agent, subject: Subject, action: Action, overrides: Overrides): Rule {
	const override = overrides.get(agent.name, subject.name, action);
	if (action === 'read') {
		return override ?? (subject.sensitive ? agent.policy.readSensitive : agent.policy.read);
	}
	if (action === 'send') {
		return strictest([override ?? agent.policy.send, 'ask']);
	}
	if (!isGated(subject)) {
		return 'allow';
	}
	const ownRule: Rule = subject.effect === 'mutating' ? agent.policy.mutating : 'ask';
	const rule = override ?? ownRule;
	if (hasFloor(subject)) {
		return strictest([rule, 'ask']);
	}
	return rule;
}
