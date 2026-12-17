import type { Agent } from '../agents/agents.ts';
import { parseTarget, targetLabel } from '../capability/target.ts';
import { collect, type CollectResult, type Limit } from './collect.ts';
import { conversationReceiver, readable } from './conversation-receiver.ts';
import type { Gate } from './gate.ts';
import { readableInstead } from './instead.ts';
import { askerFor } from './invoker.ts';
import { NOBODY, handOver } from './receiver.ts';

export type DeliverRequest = {
	/** A program in the agent's own home, or "caps/<group>/<name>". */
	name: string;
	input?: unknown;
	maxValues?: number;
	limit?: Limit;
};

/** What an agent's conversation received from a run. */
export type Delivery =
	/** One value, or a list. `cutShortAfterMs`: its time ran out, and these are the values so far. */
	| { kind: 'output'; output: unknown; cutShortAfterMs?: number }
	/** It gives nothing, and it finished. */
	| { kind: 'done' }
	/** It failed, and the agent may read why. */
	| { kind: 'failed'; error: unknown }
	| { kind: 'nothing-arrived'; afterMs: number }
	/** It read data the agent may not. The same however the run ended. */
	| { kind: 'withheld'; schema: string | undefined; instead: string[] };

/** Runs something for an agent, and gives its conversation as much as the read rule allows. */
export async function deliver(gate: Gate, agent: Agent, request: DeliverRequest): Promise<Delivery> {
	const { ui } = gate;
	const { name } = request;
	const title = targetLabel(name);
	const invokable = gate.resolve(agent, agent, name);
	const run = await collect(gate, { who: agent.conversation, owner: agent, ...request });
	const delivery = deliveryOf(run);
	const hasOutput = delivery.kind === 'output';
	if (hasOutput) {
		ui.show(title, delivery.output, readable(agent, run.read) ? agent.name : undefined);
	}

	// With no output to ask about, asking would tell the agent how the run ended.
	const asker = hasOutput ? askerFor(agent.conversation, ui) : NOBODY;
	const handed = await handOver(delivery, run.read, conversationReceiver<Delivery>(agent), asker);
	if (handed.kind === 'accepted') {
		return handed.result;
	}
	if (delivery.kind === 'failed') {
		ui.log(agent.name, `${title} failed`, errorText(delivery.error));
	}
	if (delivery.kind === 'nothing-arrived') {
		ui.log(agent.name, `${title} gave nothing within ${delivery.afterMs / 1000} s`);
	}
	// Built from what was known before it ran, so how the run ended can't signal a secret.
	const declared = invokable.shape ? invokable.shape.schema : run.schema;
	const schema = mayKnowSource(agent, name) ? declared : undefined;
	return { kind: 'withheld', schema, instead: await readableInstead(agent, name) };
}

/** What a run has for the agent, before any rule. */
function deliveryOf({ ending, values, gives, limit }: CollectResult): Delivery {
	if (ending.kind === 'failed') {
		return { kind: 'failed', error: ending.error };
	}
	if (ending.kind === 'timed-out' && values.length === 0) {
		return { kind: 'nothing-arrived', afterMs: limit };
	}
	if (gives === 'none') {
		// Nothing to read, but that it finished is derived from whatever it read on the way.
		return { kind: 'done' };
	}
	const output = values.length === 1 ? values[0] : values;
	if (ending.kind === 'timed-out') {
		return { kind: 'output', output, cutShortAfterMs: limit };
	}
	return { kind: 'output', output };
}

/** A schema can hold a constant its author had read, so it is shown only where that is already held. */
function mayKnowSource(agent: Agent, name: string): boolean {
	const target = parseTarget(name);
	return target.kind === 'capability' || agent.conversation.holds.covers(agent.programs.labelsOf(target.name));
}

function errorText(error: unknown): string {
	if (error instanceof Error) {
		return error.message;
	}
	return String(error);
}
