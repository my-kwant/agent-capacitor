import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRIDGE, listenForHarnesses, type Admission, type HarnessEndpoint } from '@ajit/mcp';
import type { Runtime } from '@ajit/runtime';
import type { Harnesses } from './commands.ts';
import type { Terminal } from './terminal.ts';

// Where a harness on this machine, such as Claude Desktop, reaches an open
// agent: the socket it comes in at, who is let in, and what the user is told
// to give the harness.

/** What the user gives a harness so it starts the bridge for `agent`: Node and both paths in full, since a harness may start it from anywhere, with little on its PATH. */
export function harnessesAt(socket: string): Harnesses {
	return {
		howToConnect: (agent) => {
			const entry = { command: process.execPath, args: [fileURLToPath(BRIDGE), socket, agent] };
			const config = JSON.stringify({ mcpServers: { [`a-jit-${agent}`]: entry } }, null, 2);
			return `To connect a harness to ${agent}, have it start this as a local MCP server. For Claude Desktop: Settings, Developer, Edit Config, and merge this into claude_desktop_config.json, then quit and reopen it:
${config}
Keep this page open while you use it: what ${agent} runs, its questions and its views appear here.`;
		},
	};
}

/** Listens for harnesses. Only an open agent is reached this way: one the model here drives has a conversation of its own to keep whole. */
export async function openToHarnesses(socket: string, runtime: Runtime, terminal: Terminal): Promise<HarnessEndpoint> {
	const admit = (name: string): Admission => {
		const operations = runtime.agent(name);
		if (!operations) {
			return { ok: false, reason: `a-jit has no agent "${name}". Make it on a-jit's page with: /new @${name} <group,group> open` };
		}
		if (operations.agent.containment.kind !== 'open') {
			return { ok: false, reason: `"${name}" is driven by the model in a-jit, not by a harness. Make one for a harness with: /new @<agent> <group,group> open` };
		}
		terminal.say('system', `A harness connected as @${name}.`);
		return { ok: true, operations };
	};
	await mkdir(dirname(socket), { recursive: true });
	return listenForHarnesses(socket, admit);
}
