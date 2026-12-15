import { CapabilityRules } from './capability-rules.ts';
import { DEFAULT_POLICY, decide, judgedWithin, subjectOf, type Policy } from '../policy/decide.ts';
import type { Principal } from '../policy/principal.ts';
import { strictest, type Action, type Rule } from '../policy/rule.ts';
import { NOTHING_HELD, NO_RECORD, holdsAll, merged, type Held } from '../policy/taint.ts';
import { Programs } from '../programs/programs.ts';
import type { Dirs } from '../programs/workspace.ts';
import type { CatalogueEntry } from '../capability/catalogue.ts';
import { memoryStore, type AgentRecord, type Store } from './store.ts';

// Only `Agents` makes agents, so the classes are exported as types alone.

/** Where the agents' model runs: what an agent reads is sent there. */
export type ModelLocation = 'local' | 'external';

/** What every agent of one registry shares. */
type Shared = {
	readonly store: Store;
	readonly caps: ReadonlyMap<string, CatalogueEntry>;
	readonly dirs: Dirs;
	model: ModelLocation;
};

/** Messages with the model, and what they hold. Neither means anything without the other, so both clear together. */
class Conversation {
	constructor(
		private readonly store: Store,
		private readonly agentName: string,
	) { }

	/** The caller's own type: core never reads them. */
	get messages(): unknown[] {
		return this.store.conversations.get(this.agentName) ?? [];
	}

	keep(messages: unknown[]) {
		this.store.conversations.set(this.agentName, messages);
	}

	get holds(): Held {
		return this.store.contexts.get(this.agentName) ?? NOTHING_HELD;
	}

	/** The agent received output that holds `more`. */
	absorb(more: Held) {
		this.store.contexts.set(this.agentName, merged(this.holds, more));
	}

	startFresh() {
		this.store.conversations.delete(this.agentName);
		this.store.contexts.delete(this.agentName);
	}
}

class Agent implements Principal {
	readonly conversation: Conversation;
	/** For single capabilities. They come before its policy. */
	readonly rules: CapabilityRules;
	readonly programs: Programs;

	constructor(
		private record: AgentRecord,
		private readonly shared: Shared,
	) {
		this.conversation = new Conversation(shared.store, record.name);
		this.rules = new CapabilityRules(shared.store.overrides, record.name);
		this.programs = new Programs(shared.dirs, shared.store, shared.caps, this);
	}

	get name(): string {
		return this.record.name;
	}

	get groups(): readonly string[] {
		return this.record.groups;
	}

	get policy(): Readonly<Policy> {
		return this.record.policy;
	}

	get model(): ModelLocation {
		return this.shared.model;
	}

	setPolicy(change: Partial<Policy>) {
		this.record = { ...this.record, policy: { ...this.record.policy, ...change } };
		this.shared.store.agents.set(this.record.name, this.record);
	}

	reaches(cap: CatalogueEntry): boolean {
		return this.record.groups.includes(cap.group);
	}

	capabilities(): CatalogueEntry[] {
		return [...this.shared.caps.values()].filter((cap) => this.reaches(cap));
	}

	/** Its runs start out holding what its conversation holds. */
	get holds(): Held {
		return this.conversation.holds;
	}

	takeIn(held: Held): boolean {
		if (holdsAll(this.holds, held)) {
			return true;
		}
		if (strictest(this.readRules(held).map(({ rule }) => rule)) !== 'allow') {
			return false;
		}
		this.conversation.absorb(held);
		return true;
	}

	/** Each source in `held`, with its rule for reading it there. One the catalogue doesn't have is denied. */
	readRules(held: Held): { source: string; rule: Rule }[] {
		return [...held.sources].map((source) => {
			if (source === NO_RECORD) {
				return { source, rule: this.record.policy.readSensitive };
			}
			const subject = subjectOf(this.shared.caps, source);
			if (!subject) {
				return { source, rule: 'deny' as const };
			}
			return { source, rule: decide(this.record.policy, judgedWithin(held, subject), 'read', this.rules.get(source, 'read')) };
		});
	}

	/** Its rule for a capability or projection. One the catalogue doesn't have is denied. */
	ruleFor(subjectName: string, action: Action): Rule {
		const subject = subjectOf(this.shared.caps, subjectName);
		if (!subject) {
			return 'deny';
		}
		return decide(this.record.policy, subject, action, this.rules.get(subjectName, action));
	}
}

export type { Agent, Conversation };

/** The registry: every agent of one installation. */
export class Agents {
	private readonly byName = new Map<string, Agent>();
	private readonly shared: Shared;

	constructor(caps: ReadonlyMap<string, CatalogueEntry>, dirs: Dirs, store: Store = memoryStore()) {
		this.shared = { store, caps, dirs, model: 'external' };
		for (const record of store.agents.values()) {
			this.byName.set(record.name, new Agent(record, this.shared));
		}
	}

	/** External unless set, so forgetting to set it fails safe. */
	get model(): ModelLocation {
		return this.shared.model;
	}

	set model(model: ModelLocation) {
		this.shared.model = model;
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
