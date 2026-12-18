import { Agents, Gate, Triggers, type CatalogueEntry, type Dirs, type GateUi, type Store } from '@ajit/core';
import { agentOperations, type AgentOperations, type ViewPort } from './agent-api.ts';
import type { ViewSetup } from './view-compile.ts';

// a-jit with nothing in front of it: no page, no model and no transport. An
// app puts those around it, and tests drive it as it is.

export type RuntimeOptions = {
	caps: ReadonlyMap<string, CatalogueEntry>;
	/** Where the capabilities were loaded from, and where agent homes go. */
	dirs: Dirs;
	/** What it remembers. Left out, it lasts as long as the process. */
	store?: Store;
	/** How its questions, outputs and notes reach the user. */
	ui: GateUi;
	/** Where the views agents show go. */
	views: ViewPort;
	/** What views are built with. */
	viewSetup?: ViewSetup;
};

export type Runtime = {
	readonly gate: Gate;
	readonly agents: Agents;
	readonly triggers: Triggers;
	/** What the agent of that name may ask. Undefined if there is none. */
	agent(name: string): AgentOperations | undefined;
};

export function createRuntime({ caps, dirs, store, ui, views, viewSetup }: RuntimeOptions): Runtime {
	const agents = new Agents(caps, dirs, store);
	const gate = new Gate(caps, ui);
	const triggers = new Triggers(gate);
	return {
		gate,
		agents,
		triggers,
		agent(name) {
			const agent = agents.get(name);
			if (!agent) {
				return undefined;
			}
			return agentOperations(gate, views, agent, { triggers, declassify: 'offered', ...(viewSetup ? { views: viewSetup } : {}) });
		},
	};
}
