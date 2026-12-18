import { chmod, rm } from 'node:fs/promises';
import { connect, createServer, type Server as NetServer, type Socket } from 'node:net';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { AgentOperations } from '@ajit/runtime';
import { mcpServer } from './server.ts';

// Where a harness on this machine reaches its agent: a socket only its owner
// can open, so no key has to be kept anywhere. It says which agent it is for
// on its first line, and from then on the socket carries MCP, a message a line.

/** Whether a harness may act as the agent it named. */
export type Admission = { ok: true; operations: AgentOperations } | { ok: false; reason: string };

export type HarnessEndpoint = {
	readonly path: string;
	/** Harnesses connected now, by agent. */
	connected(): string[];
	close(): Promise<void>;
};

/** The first line may not be longer, or take longer to arrive. */
const HELLO = { maxBytes: 4096, withinMs: 5_000 };

/** A path for `name` that works as a socket here: on Windows, sockets are named pipes. */
export function socketPath(fileOnPosix: string, name: string): string {
	return process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : fileOnPosix;
}

/** Listens at `path`. `admit` is asked once for each connection, with the agent it named. */
export async function listenForHarnesses(path: string, admit: (agent: string) => Admission): Promise<HarnessEndpoint> {
	const open = new Map<Socket, string>();
	const server = createServer((socket) => {
		socket.on('error', () => socket.destroy());
		socket.on('close', () => open.delete(socket));
		welcome(socket, admit).then(
			(agent) => agent !== undefined && open.set(socket, agent),
			() => socket.destroy(),
		);
	});
	await listen(server, path);
	if (process.platform !== 'win32') {
		await chmod(path, 0o600);
	}
	return {
		path,
		connected: () => [...new Set(open.values())],
		close: async () => {
			for (const socket of open.keys()) {
				socket.destroy();
			}
			await new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
}

/** Reads who it is for, answers, and hands the socket to an MCP server. Gives the agent's name if it was let in. */
async function welcome(socket: Socket, admit: (agent: string) => Admission): Promise<string | undefined> {
	const { line, rest } = await firstLine(socket);
	const agent = agentNamedIn(line);
	const admission: Admission = agent === undefined ? { ok: false, reason: 'The first line must be {"agent":"<name>"}.' } : admit(agent);
	if (!admission.ok) {
		socket.end(`${JSON.stringify({ ok: false, reason: admission.reason })}\n`);
		return undefined;
	}
	socket.write(`${JSON.stringify({ ok: true })}\n`);
	// Whatever came with the first line belongs to MCP.
	if (rest.length > 0) {
		socket.unshift(rest);
	}
	const server = mcpServer(admission.operations);
	socket.on('close', () => void server.close().catch(() => {}));
	await server.connect(new StdioServerTransport(socket, socket));
	// Reading the first line paused it, and a listener alone doesn't start a paused stream again.
	socket.resume();
	return agent;
}

function agentNamedIn(line: string): string | undefined {
	try {
		const hello = JSON.parse(line) as { agent?: unknown };
		return typeof hello.agent === 'string' ? hello.agent : undefined;
	} catch {
		return undefined;
	}
}

function firstLine(socket: Socket): Promise<{ line: string; rest: Buffer }> {
	return new Promise((resolve, reject) => {
		let received = Buffer.alloc(0);
		const tooSlow = setTimeout(() => finish(() => reject(new Error('No first line in time.'))), HELLO.withinMs);
		const finish = (settle: () => void) => {
			clearTimeout(tooSlow);
			socket.off('data', onData);
			socket.off('close', onClose);
			socket.pause();
			settle();
		};
		const onClose = () => finish(() => reject(new Error('Closed before its first line.')));
		const onData = (chunk: Buffer) => {
			received = Buffer.concat([received, chunk]);
			const end = received.indexOf('\n');
			if (end >= 0) {
				return finish(() => resolve({ line: received.subarray(0, end).toString('utf8'), rest: received.subarray(end + 1) }));
			}
			if (received.length > HELLO.maxBytes) {
				finish(() => reject(new Error('Its first line is too long.')));
			}
		};
		socket.on('data', onData);
		socket.on('close', onClose);
	});
}

/** Listens, clearing away a socket file that nothing answers at: what a server that didn't shut down leaves behind. */
async function listen(server: NetServer, path: string): Promise<void> {
	try {
		await listenOnce(server, path);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE' || (await answers(path))) {
			throw err;
		}
		await rm(path, { force: true });
		await listenOnce(server, path);
	}
}

function listenOnce(server: NetServer, path: string): Promise<void> {
	return new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(path, () => {
			server.off('error', reject);
			resolve();
		});
	});
}

function answers(path: string): Promise<boolean> {
	return new Promise((resolve) => {
		const probe = connect(path);
		probe.once('connect', () => {
			probe.destroy();
			resolve(true);
		});
		probe.once('error', () => resolve(false));
	});
}
