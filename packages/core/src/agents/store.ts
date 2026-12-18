import type { Containment } from '../policy/containment.ts';
import type { Policy } from '../policy/decide.ts';
import type { Declassification } from '../policy/declassify.ts';
import type { Action, Rule } from '../policy/rule.ts';
import type { Labels } from '../policy/labels.ts';
import type { ProgramRecord } from '../programs/programs.ts';

// What is remembered about agents. README.md says what a store may rely on.

/** One kind of record, by name. The methods are Map's, so a Map is a Table. */
export interface Table<Value> {
	get(name: string): Value | undefined;
	set(name: string, value: Value): void;
	has(name: string): boolean;
	delete(name: string): void;
	keys(): Iterable<string>;
	values(): Iterable<Value>;
	readonly size: number;
}

/** What `Agents` makes an `Agent` from. `containment` left out: contained, as every agent was before there was a choice. */
export type AgentRecord = { name: string; groups: string[]; policy: Policy; containment?: Containment };

/** Subject name → action → rule. */
export type SubjectRules = Record<string, Partial<Record<Action, Rule>>>;

/** Keyed by agent name, except `programs` and `authored`: "<agent>/<program>". */
export interface Store {
	agents: Table<AgentRecord>;
	/** Each agent's rules for single capabilities. */
	overrides: Table<SubjectRules>;
	/** What each agent's own programs may make readable to it. */
	declassifications: Table<Declassification[]>;
	/** What each agent's conversation holds. */
	contexts: Table<Labels>;
	/** Each agent's messages with its model. */
	conversations: Table<unknown[]>;
	/** What each program's last save found. */
	programs: Table<ProgramRecord>;
	/** What each program's agent held when it wrote it. */
	authored: Table<Labels>;
}

/** A store that lasts as long as the process. */
export function memoryStore(): Store {
	return {
		agents: new Map(),
		overrides: new Map(),
		declassifications: new Map(),
		contexts: new Map(),
		conversations: new Map(),
		programs: new Map(),
		authored: new Map(),
	};
}
