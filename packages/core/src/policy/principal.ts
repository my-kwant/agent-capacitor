import type { CatalogueEntry } from '../capability/catalogue.ts';
import type { Action, Rule } from './rule.ts';

/** Whose reach and rules apply: an agent, or the user. It holds nothing: what acts for it does (`Invoker`). */
export interface Principal {
	/** How it is named to the user. */
	readonly name: string;
	reaches(cap: CatalogueEntry): boolean;
	ruleFor(subjectName: string, action: Action): Rule;
	/** Where an "always" is kept. Undefined: nowhere, so it is never offered. */
	readonly rules: { set(subjectName: string, action: Action, rule: Rule): void } | undefined;
}
