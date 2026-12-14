import type { Gives } from './define.ts';
import type { Action, AgentRecord, Rule } from './policy.ts';
import type { Held } from './taint.ts';

// Everything a-jit remembers between calls, behind one interface. The runtime,
// the programs and the server's conversations keep no state of their own
// beyond what is running right now (shared runs, an agent's line of waiting
// messages), so persistence is a second implementation of Store, and two
// runtimes in one process share nothing unless they are given the same one.
//
// What a store is told:
//   - Every change arrives as a `set` or a `delete`. Code that changes a value
//     it got from a table (an agent's policy, a conversation's history) sets
//     it again afterwards, so an implementation on disk sees the write.
//   - Values are plain data, except that what a conversation holds is in Sets.
//
// Programs' sources are not here: they are files in the agent's home, where
// tsc and esbuild read them. `Dirs` says where. What a save found is here.

/** Where capabilities are loaded from and where agent homes are written. */
export type Dirs = { caps: string; homes: string };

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

/**
 * What saving a program found. One that didn't typecheck is broken and
 * doesn't run. For one that did: what it gives, read from its types, and the
 * schemas it declares, as zod source. Either is absent when it couldn't be
 * told (a return type of `any`, a module that throws when loaded). They are
 * what the program promises before it has run; a run still says what it gave.
 */
export type ProgramRecord =
	| { state: 'broken' }
	| { state: 'checked'; gives?: Gives; schema?: string };

/** One agent's rules for single capabilities: subject name → action → rule. */
export type SubjectRules = Record<string, Partial<Record<Action, Rule>>>;

export interface Store {
	/** Agents by name. */
	agents: Table<AgentRecord>;
	/** Per-capability rules, by agent name: "always" answers, and what the user set. */
	overrides: Table<SubjectRules>;
	/** What each agent's conversation holds, by agent name. */
	contexts: Table<Held>;
	/** Each agent's conversation with its model, by agent name. The messages are the caller's own type. */
	conversations: Table<unknown[]>;
	/** What the last save of each program found, as "<agent>/<name>". */
	programs: Table<ProgramRecord>;
}

/** A store that lasts as long as the process. */
export function memoryStore(): Store {
	return {
		agents: new Map(),
		overrides: new Map(),
		contexts: new Map(),
		conversations: new Map(),
		programs: new Map(),
	};
}
