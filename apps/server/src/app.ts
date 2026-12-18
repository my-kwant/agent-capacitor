import type { Model } from '@ajit/agents';
import type { Agents, CatalogueEntry, Dirs, Gate, Store, Triggers } from '@ajit/core';
import { createRuntime, type Runtime } from '@ajit/runtime';
import { Shell, type Harnesses } from './commands.ts';
import { Conversations } from './conversations.ts';
import { Terminal } from './terminal.ts';

// The app without its transport: the runtime, the terminal it reports to, the
// queue of messages for each agent, and the shell. main.ts puts HTTP in front
// of it; the scenarios drive it directly, so both run the same wiring.

export type App = {
	terminal: Terminal;
	runtime: Runtime;
	gate: Gate;
	agents: Agents;
	triggers: Triggers;
	conversations: Conversations;
	shell: Shell;
};

/**
 * Wires the app around loaded capabilities and a model. `dirs`: where the
 * capabilities were loaded from and where agent homes go. `store`: what it
 * remembers; left out, it lasts as long as the process. `harnesses`: what the
 * shell says of connecting one; left out, nothing listens for any.
 */
export function createApp(caps: Map<string, CatalogueEntry>, model: Model, dirs: Dirs, store?: Store, harnesses?: Harnesses): App {
	const terminal = new Terminal();
	const runtime = createRuntime({ caps, dirs, ui: terminal.gateUi, views: terminal, ...(store ? { store } : {}) });
	const { gate, agents, triggers } = runtime;
	const conversations = new Conversations(runtime, terminal, model);
	const shell = new Shell(gate, agents, terminal, conversations, triggers, harnesses);
	return { terminal, runtime, gate, agents, triggers, conversations, shell };
}
