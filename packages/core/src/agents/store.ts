import type { Policy } from '../policy/decide.ts';
import type { Action, Rule } from '../policy/rule.ts';
import type { Taint } from '../policy/taint.ts';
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

/** What `Agents` makes an `Agent` from. */
export type AgentRecord = { name: string; groups: string[]; policy: Policy };

/** Subject name → action → rule. */
export type SubjectRules = Record<string, Partial<Record<Action, Rule>>>;

/** Keyed by agent name, except the last two: "<agent>/<program>". */
export interface Store {
	agents: Table<AgentRecord>;
	/** Each agent's rules for single capabilities. */
	overrides: Table<SubjectRules>;
	/** The taint of each agent's conversation. */
	contexts: Table<Taint>;
	/** Each agent's messages with its model. */
	conversations: Table<unknown[]>;
	/** What each program's last save found. */
	programs: Table<ProgramRecord>;
	/** The taint of each program: what its agent held when it wrote it. */
	authored: Table<Taint>;
}

/** A store that lasts as long as the process. */
export function memoryStore(): Store {
	return {
		agents: new Map(),
		overrides: new Map(),
		contexts: new Map(),
		conversations: new Map(),
		programs: new Map(),
		authored: new Map(),
	};
}
