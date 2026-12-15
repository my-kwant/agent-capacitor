import type { CatalogueEntry } from '../capability/catalogue.ts';
import type { Action, Rule } from './rule.ts';
import { NOTHING_HELD, type Held } from './taint.ts';

/** Who a run is for. The gate asks these questions and nothing else. */
export interface Principal {
	/** How it is named to the user. */
	readonly name: string;
	reaches(cap: CatalogueEntry): boolean;
	ruleFor(subjectName: string, action: Action): Rule;
	/** What it already holds before a run starts. */
	readonly holds: Held;
	/** Where an "always" is kept. Undefined: nowhere, so it is never offered. */
	readonly rules: { set(subjectName: string, action: Action, rule: Rule): void } | undefined;
}

/** The user: reaches and reads everything, but still confirms a change, since a command can be mistyped. */
export const USER: Principal = {
	name: 'root',
	reaches: () => true,
	ruleFor: (_subjectName, action) => (action === 'read' ? 'allow' : 'ask'),
	holds: NOTHING_HELD,
	rules: undefined,
};
