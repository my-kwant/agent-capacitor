import { CapabilityRules } from './capability-rules.ts';
import { Conversation } from './conversation.ts';
import { DEFAULT_POLICY, decide, judgedWithin, subjectOf, type Policy } from '../policy/decide.ts';
import type { Principal } from '../policy/principal.ts';
import { strictest, type Action, type Rule } from '../policy/rule.ts';
import { NO_RECORD, type Labels } from '../policy/labels.ts';
import { Programs } from '../programs/programs.ts';
import { conversationReceiver } from '../runs/conversation-receiver.ts';
import { NOBODY, handOver } from '../runs/receiver.ts';
import type { Dirs } from '../programs/workspace.ts';
import { isBuiltIn, type CatalogueEntry } from '../capability/catalogue.ts';
import { memoryStore, type AgentRecord, type Store } from './store.ts';

// Only `Agents` makes agents, so `Agent` is exported as a type alone.

/** Where the agents' model runs: what an agent reads is sent there. */
export type ModelLocation = 'local' | 'external';

/** What every agent of one registry shares. */
type Shared = {
	readonly store: Store;
	readonly caps: ReadonlyMap<string, CatalogueEntry>;
	readonly dirs: Dirs;
	model: ModelLocation;
};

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

	get sender(): string {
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

	/** Its reasoning can depend on anything in its conversation. */
	get holds(): Labels {
		return this.conversation.holds;
	}

	setPolicy(change: Partial<Policy>) {
		this.record = { ...this.record, policy: { ...this.record.policy, ...change } };
		this.shared.store.agents.set(this.record.name, this.record);
	}

	reaches(cap: CatalogueEntry): boolean {
		return isBuiltIn(cap) || this.record.groups.includes(cap.group);
	}

	capabilities(): CatalogueEntry[] {
		return [...this.shared.caps.values()].filter((cap) => this.reaches(cap));
	}

	async takeIn(labels: Labels): Promise<boolean> {
		if (this.holds.covers(labels)) {
			return true;
		}
		const handed = await handOver(undefined, labels, conversationReceiver(this), NOBODY);
		return handed.kind === 'accepted';
	}

	/** Whether it may read something derived from what `labels` names: the strictest rule across its sources. */
	readRule(labels: Labels): Rule {
		return strictest(this.readRules(labels).map(({ rule }) => rule));
	}

	/** Each source in `labels`, with its rule for reading it there. One the catalogue doesn't have is denied. */
	readRules(labels: Labels): { source: string; rule: Rule }[] {
		return labels.sources.map((source) => {
			if (source === NO_RECORD) {
				return { source, rule: this.record.policy.readSensitive };
			}
			const subject = subjectOf(this.shared.caps, source);
			if (!subject) {
				return { source, rule: 'deny' as const };
			}
			return { source, rule: decide(this.record.policy, judgedWithin(labels, subject), 'read', this.rules.get(source, 'read')) };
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

export type { Agent };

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

	get size(): number {
		return this.byName.size;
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
