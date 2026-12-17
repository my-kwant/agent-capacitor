import { Labels } from '../policy/labels.ts';
import type { Store } from './store.ts';

/** One agent's messages with its model, and the labels of what is in them. Neither means anything without the other, so both clear together. */
export class Conversation {
	constructor(
		private readonly store: Store,
		private readonly agentName: string,
	) { }

	/** The caller's own type: core never reads them. */
	get messages(): unknown[] {
		return this.store.conversations.get(this.agentName) ?? [];
	}

	/** What the agent has read in it. */
	get holds(): Labels {
		return this.store.contexts.get(this.agentName) ?? Labels.none;
	}

	keep(messages: unknown[]) {
		this.store.conversations.set(this.agentName, messages);
	}

	/** The agent was given something derived from what `labels` names. */
	receive(labels: Labels) {
		this.store.contexts.set(this.agentName, this.holds.plus(labels));
	}

	startFresh() {
		this.store.conversations.delete(this.agentName);
		this.store.contexts.delete(this.agentName);
	}
}
