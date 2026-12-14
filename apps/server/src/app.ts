import type { Model } from '@ajit/agents';
import { Runtime, type CatalogueEntry } from '@ajit/core';
import { Shell } from './commands.ts';
import { Conversations } from './conversations.ts';
import { Terminal } from './terminal.ts';

// The app without its transport: the kernel, the terminal it reports to, the
// agents' conversations and the shell. main.ts puts HTTP in front of it; the
// scenarios drive it directly, so both run the same wiring.

export type App = {
	terminal: Terminal;
	runtime: Runtime;
	conversations: Conversations;
	shell: Shell;
};

/** Wires the app around loaded capabilities and a model. Call configure() first. */
export function createApp(caps: Map<string, CatalogueEntry>, model: Model): App {
	const terminal = new Terminal();
	const runtime = new Runtime(caps, terminal.runtimeUi);
	const conversations = new Conversations(runtime, terminal, model);
	const shell = new Shell(runtime, terminal, conversations);
	return { terminal, runtime, conversations, shell };
}
