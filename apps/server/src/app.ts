import type { Model } from '@ajit/agents';
import { Agents, Gate, Triggers, type CatalogueEntry, type Dirs, type Store } from '@ajit/core';
import { Shell } from './commands.ts';
import { Conversations } from './conversations.ts';
import { Terminal } from './terminal.ts';

// The app without its transport: the gate, the agents, the terminal they
// report to, the queue of messages for each agent, and the shell. main.ts puts
// HTTP in front of it; the scenarios drive it directly, so both run the same
// wiring.

export type App = {
	terminal: Terminal;
	gate: Gate;
	agents: Agents;
	triggers: Triggers;
	conversations: Conversations;
	shell: Shell;
};

/**
 * Wires the app around loaded capabilities and a model. `dirs`: where the
 * capabilities were loaded from and where agent homes go. `store`: what it
 * remembers; left out, it lasts as long as the process.
 */
export function createApp(caps: Map<string, CatalogueEntry>, model: Model, dirs: Dirs, store?: Store): App {
	const terminal = new Terminal();
	const agents = new Agents(caps, dirs, store);
	const gate = new Gate(caps, terminal.gateUi);
	const triggers = new Triggers(gate);
	const conversations = new Conversations(gate, agents, terminal, model, triggers);
	const shell = new Shell(gate, agents, terminal, conversations, triggers);
	return { terminal, gate, agents, triggers, conversations, shell };
}
