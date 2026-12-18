import type { CatalogueEntry } from '../capability/catalogue.ts';
import { Labels } from '../policy/labels.ts';
import type { Action, Rule } from '../policy/rule.ts';
import { conversationReceiver } from '../runs/conversation-receiver.ts';
import { askTheUser, type Invoker } from '../runs/invoker.ts';
import { NOBODY, handOver } from '../runs/receiver.ts';
import type { Agent } from './agents.ts';
import type { Store } from './store.ts';

/**
 * One agent's messages with its model, and the labels of what is in them. Neither
 * means anything without the other, so both clear together. It is what acts when
 * the agent decides something: its reasoning can depend on anything in here.
 */
export class Conversation implements Invoker {
	readonly escalate = askTheUser;
	readonly grants = [];

	constructor(
		private readonly store: Store,
		private readonly agent: Agent,
	) { }

	get name(): string {
		return this.agent.name;
	}

	get sender(): string {
		return this.agent.name;
	}

	get rules(): Invoker['rules'] {
		return this.agent.rules;
	}

	/** The caller's own type: core never reads them. */
	get messages(): unknown[] {
		return this.store.conversations.get(this.name) ?? [];
	}

	/**
	 * What the agent has read in it. An open agent also holds whatever its
	 * harness read, from the start and after starting fresh: nothing here can
	 * see that it forgot.
	 */
	get holds(): Labels {
		const read = this.store.contexts.get(this.name) ?? Labels.none;
		return this.agent.containment.kind === 'open' ? read.plus(Labels.fromHarness) : read;
	}

	reaches(cap: CatalogueEntry): boolean {
		return this.agent.reaches(cap);
	}

	ruleFor(subjectName: string, action: Action): Rule {
		return this.agent.ruleFor(subjectName, action);
	}

	keep(messages: unknown[]) {
		this.store.conversations.set(this.name, messages);
	}

	/** The agent was given something derived from what `labels` names. */
	receive(labels: Labels) {
		this.store.contexts.set(this.name, this.holds.plus(labels));
	}

	/** Adds `labels` to what it holds, if the agent may read that without asking; says whether it did. */
	async takeIn(labels: Labels): Promise<boolean> {
		if (this.holds.covers(labels)) {
			return true;
		}
		const handed = await handOver(undefined, labels, conversationReceiver(this.agent), NOBODY);
		return handed.kind === 'accepted';
	}

	startFresh() {
		this.store.conversations.delete(this.name);
		this.store.contexts.delete(this.name);
	}
}
