export type Rule = 'allow' | 'ask' | 'deny';

/** Read a run's output, start a change, or call outside while holding private data. */
export type Action = 'read' | 'change' | 'send';
export const ACTIONS: readonly Action[] = ['read', 'change', 'send'];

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
