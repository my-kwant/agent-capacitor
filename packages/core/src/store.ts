import type { Action, Agent, Rule } from './policy.ts';
import type { Context } from './runtime.ts';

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
//   - Values are plain data, except that a Context holds Sets.
//
// Programs' sources are not here: they are files in the agent's home, where
// tsc and esbuild read them. `Dirs` says where.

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

/** One agent's rules for single capabilities: subject name → action → rule. */
export type SubjectRules = Record<string, Partial<Record<Action, Rule>>>;

export interface Store {
	/** Agents by name. */
	agents: Table<Agent>;
	/** Per-capability rules, by agent name: "always" answers, and what the user set. */
	overrides: Table<SubjectRules>;
	/** What each agent's conversation holds, by agent name. */
	contexts: Table<Context>;
	/** Each agent's conversation with its model, by agent name. The messages are the caller's own type. */
	conversations: Table<unknown[]>;
	/** Programs whose last save didn't typecheck, as "<agent>/<name>". They don't run. */
	brokenPrograms: Table<true>;
}

/** A store that lasts as long as the process. */
export function memoryStore(): Store {
	return {
		agents: new Map(),
		overrides: new Map(),
		contexts: new Map(),
		conversations: new Map(),
		brokenPrograms: new Map(),
	};
}
