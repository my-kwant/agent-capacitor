import { CapabilityRules, DEFAULT_POLICY, decide, type Action, type AgentRecord, type Policy, type Rule } from './policy.ts';
import { Programs } from './programs.ts';
import { subjectOf, type CatalogueEntry } from './registry.ts';
import type { Context, ModelLocation, Taint } from './runtime.ts';
import { memoryStore, type Dirs, type Store } from './store.ts';

// An agent, as the app holds it: one object that carries what it can reach,
// its rules, its conversation and its programs. Whoever has the object needs
// nothing else to ask what the agent may do, so the gate keeps no table of
// agents and looks nothing up.
//
// How it is organized:
//   - `Agents` is the registry and the only thing that reads or writes the
//     store. It makes every Agent, from a stored record or a new one. The
//     classes themselves are not exported, only their types, so no other
//     module can make an agent: one in hand is one the registry made.
//   - `Agent` answers from its own state: `capabilities()`, `ruleFor`,
//     `conversation`, `programs`. Changing it goes through its methods, which
//     write the store.
//   - `Conversation` is the agent's messages with its model together with
//     what those messages hold. `startFresh` clears both, since neither
//     means anything without the other.

/** What every agent of one registry shares. */
type Shared = {
	store: Store;
	caps: ReadonlyMap<string, CatalogueEntry>;
	dirs: Dirs;
	settings: { model: ModelLocation };
};

const NOTHING_HELD: Context = { labels: new Set(), sources: new Set() };

/**
 * An agent's conversation: the messages it has exchanged with its model, and
 * what those messages hold, as the labels and sources of every output it has
 * read. Each run of the agent starts from these labels, so what it read
 * earlier still counts; a withheld run adds nothing. Only starting fresh
 * clears them.
 */
class Conversation {
	constructor(
		private readonly store: Store,
		private readonly agentName: string,
	) { }

	/** The messages so far. They are the caller's own type: core never reads them. */
	get messages(): unknown[] {
		return this.store.conversations.get(this.agentName) ?? [];
	}

	/** Stores the messages after a turn. */
	keep(messages: unknown[]) {
		this.store.conversations.set(this.agentName, messages);
	}

	/** What the conversation holds. Read-only: `absorb` and `startFresh` are the only ways it changes. */
	get holds(): Context {
		return this.store.contexts.get(this.agentName) ?? NOTHING_HELD;
	}

	/** The agent read output derived from `taint`: its conversation now holds that too. */
	absorb(taint: Taint) {
		const held = this.holds;
		this.store.contexts.set(this.agentName, {
			labels: new Set([...held.labels, ...taint.labels]),
			sources: new Set([...held.sources, ...taint.caps]),
		});
	}

	/** Starts over: the messages go, and with them what they held. */
	startFresh() {
		this.store.conversations.delete(this.agentName);
		this.store.contexts.delete(this.agentName);
	}
}

class Agent {
	readonly conversation: Conversation;
	/** Its rules for single capabilities, which come before its policy. */
	readonly rules: CapabilityRules;
	/** The programs in its home. */
	readonly programs: Programs;

	constructor(
		private record: AgentRecord,
		private readonly shared: Shared,
	) {
		this.conversation = new Conversation(shared.store, record.name);
		this.rules = new CapabilityRules(shared.store.overrides, record.name);
		this.programs = new Programs(shared.dirs, shared.store.programs, shared.caps, this);
	}

	get name(): string {
		return this.record.name;
	}

	/** The capability groups it was given. */
	get groups(): readonly string[] {
		return this.record.groups;
	}

	/** Its own rules, by kind of capability. Changed with `setPolicy`. */
	get policy(): Readonly<Policy> {
		return this.record.policy;
	}

	/** Where its model runs: what it reads is sent there. */
	get model(): ModelLocation {
		return this.shared.settings.model;
	}

	/** Changes some of its own rules. */
	setPolicy(change: Partial<Policy>) {
		this.record = { ...this.record, policy: { ...this.record.policy, ...change } };
		this.shared.store.agents.set(this.record.name, this.record);
	}

	/** The capabilities it can reach: those in its groups. */
	capabilities(): CatalogueEntry[] {
		return [...this.shared.caps.values()].filter((cap) => this.record.groups.includes(cap.group));
	}

	/**
	 * What it may do with the named capability or projection without asking.
	 * One the catalogue doesn't hold is denied.
	 */
	ruleFor(subjectName: string, action: Action): Rule {
		const subject = subjectOf(this.shared.caps, subjectName);
		if (!subject) {
			return 'deny';
		}
		return decide(this.record.policy, subject, action, this.rules.get(subjectName, action));
	}
}

export type { Agent, Conversation };

/**
 * The agents of one installation. `store`: what it remembers of them; two
 * registries share nothing unless they are given the same store.
 */
export class Agents {
	/** Where the agents' model runs. External unless set, as a capability is. */
	model: ModelLocation = 'external';
	private readonly byName = new Map<string, Agent>();
	private readonly shared: Shared;

	constructor(caps: ReadonlyMap<string, CatalogueEntry>, dirs: Dirs, store: Store = memoryStore()) {
		const registry = this;
		this.shared = {
			store,
			caps,
			dirs,
			settings: {
				get model() {
					return registry.model;
				},
			},
		};
		for (const record of store.agents.values()) {
			this.byName.set(record.name, new Agent(record, this.shared));
		}
	}

	get(name: string): Agent | undefined {
		return this.byName.get(name);
	}

	has(name: string): boolean {
		return this.byName.has(name);
	}

	get size(): number {
		return this.byName.size;
	}

	names(): string[] {
		return [...this.byName.keys()];
	}

	all(): Agent[] {
		return [...this.byName.values()];
	}

	/** Makes an agent that reaches `groups`, with the default policy unless given one. */
	create(name: string, groups: readonly string[], policy: Policy = DEFAULT_POLICY): Agent {
		if (this.byName.has(name)) {
			throw new Error(`An agent named "${name}" already exists.`);
		}
		const record: AgentRecord = { name, groups: [...groups], policy: { ...policy } };
		this.shared.store.agents.set(name, record);
		const agent = new Agent(record, this.shared);
		this.byName.set(name, agent);
		return agent;
	}
}
