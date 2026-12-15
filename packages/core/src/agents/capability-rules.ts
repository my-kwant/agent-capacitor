import { ACTIONS, type Action, type Rule } from '../policy/rule.ts';
import type { SubjectRules, Table } from './store.ts';

/** One agent's rules for single capabilities: "always" answers, and what /allow, /ask and /deny set. */
export class CapabilityRules {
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

	/** Removes every rule for `action`. */
	clear(action: Action) {
		for (const subjectName of Object.keys(this.subjects)) {
			this.set(subjectName, action, undefined);
		}
	}

	/** Removes every rule for one capability or projection. */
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
