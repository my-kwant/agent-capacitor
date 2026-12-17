import type { CatalogueEntry } from '../capability/catalogue.ts';
import type { Action, Rule } from './rule.ts';
import { Labels } from './labels.ts';

/** Who a run is for. The gate asks these questions and nothing else. */
export interface Principal {
	/** How it is named to the user. */
	readonly name: string;
	/** Who its notifications are from: the agent, for one of its views too. */
	readonly sender: string;
	reaches(cap: CatalogueEntry): boolean;
	ruleFor(subjectName: string, action: Action): Rule;
	/** What it holds now. A run it starts keeps this. */
	readonly holds: Labels;
	/** Where an "always" is kept. Undefined: nowhere, so it is never offered. */
	readonly rules: { set(subjectName: string, action: Action, rule: Rule): void } | undefined;
}

/** The user: reaches and reads everything, but still confirms a change, since a command can be mistyped. */
export const USER: Principal = {
	name: 'root',
	sender: 'root',
	reaches: () => true,
	ruleFor: (_subjectName, action) => (action === 'read' ? 'allow' : 'ask'),
	holds: Labels.none,
	rules: undefined,
};
