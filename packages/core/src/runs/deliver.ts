import type { Agent } from '../agents/agents.ts';
import { parseTarget, targetLabel } from '../capability/target.ts';
import { holdsAll } from '../policy/taint.ts';
import { collect, type Limit } from './collect.ts';
import type { Gate } from './gate.ts';
import { readableInstead } from './instead.ts';
import { mayRead, readable } from './read.ts';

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
	const run = await collect(gate, { who: agent, owner: agent, ...request });
	const { ending } = run;
	const mayReadIt = readable(agent, run.taint);
	// Built from what was known before it ran, so how the run ended can't signal a secret.
	const withheld = async (): Promise<Delivery> => {
		const declared = invokable.shape ? invokable.shape.schema : run.schema;
		const schema = mayKnowSource(agent, name) ? declared : undefined;
		return { kind: 'withheld', schema, instead: await readableInstead(agent, name) };
	};

	if (ending.kind === 'failed') {
		if (mayReadIt) {
			agent.conversation.absorb(run.taint);
			return { kind: 'failed', error: ending.error };
		}
		ui.log(agent.name, `${title} failed`, errorText(ending.error));
		return withheld();
	}
	if (ending.kind === 'timed-out' && run.values.length === 0) {
		if (mayReadIt) {
			agent.conversation.absorb(run.taint);
			return { kind: 'nothing-arrived', afterMs: run.limit };
		}
		ui.log(agent.name, `${title} gave nothing within ${run.limit / 1000} s`);
		return withheld();
	}
	if (run.gives === 'none') {
		// Nothing to read, but that it finished is derived from whatever it read on the way.
		if (!mayReadIt) {
			return withheld();
		}
		agent.conversation.absorb(run.taint);
		return { kind: 'done' };
	}

	const output = run.values.length === 1 ? run.values[0] : run.values;
	if (!(await mayRead(ui, agent, output, run.taint, title))) {
		return withheld();
	}
	if (ending.kind === 'timed-out') {
		return { kind: 'output', output, cutShortAfterMs: run.limit };
	}
	return { kind: 'output', output };
}

/** A schema can hold a constant its author had read, so it is shown only where that is already held. */
function mayKnowSource(agent: Agent, name: string): boolean {
	const target = parseTarget(name);
	return target.kind === 'capability' || holdsAll(agent.holds, agent.programs.authoredFrom(target.name));
}

function errorText(error: unknown): string {
	if (error instanceof Error) {
		return error.message;
	}
	return String(error);
}
