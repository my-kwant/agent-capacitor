import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import { openaiModel } from '@ajit/agents';
import { grantableGroups, loadCaps, memoryStore, sqliteStore, type Store } from '@ajit/core';
import { socketPath } from '@ajit/mcp';
import { createApp } from './app.ts';
import { harnessesAt, openToHarnesses } from './harnesses.ts';
import { startHttp } from './http.ts';
import { scriptedModel } from './demo/scripted.ts';

// Wires a-jit together: the kernel, the terminal it reports to, the agents'
// conversations, the shell, and the HTTP server that carries the page.

// apps/server/src → the repository root.
const PROJECT = join(import.meta.dirname, '..', '..', '..');

// The root's .env, wherever the server is started from: `npm start` runs it
// in apps/server.
try {
	loadEnvFile(join(PROJECT, '.env'));
} catch {
	// No .env file: settings come from the environment alone.
}
const port = Number(process.env.AJIT_PROTO_PORT || 4321);
const capsSource = capabilitiesDir();
// One home directory per port, so two servers can't wipe each other's programs.
const dirs = { caps: capsSource.dir, homes: join(PROJECT, '.proto-home', String(port)) };

const { store, storeDescription } = await openStore();

const caps = await loadCaps(dirs.caps);
if (capsSource.kind === 'demo') {
	console.log(`No caps/ folder: using the eval's demo capabilities, on fixed data (${capsSource.dir}).`);
}
const { AJIT_BASE_URL, AJIT_API_KEY, AJIT_MODEL, AJIT_MODEL_LOCATION } = process.env;
let model = scriptedModel();
let modelDescription = 'scripted model (set AJIT_MODEL for a real one)';
if (AJIT_MODEL) {
	const baseUrl = AJIT_BASE_URL || 'http://localhost:1234/v1';
	const apiKey = AJIT_API_KEY || 'lm-studio';
	model = openaiModel(baseUrl, apiKey, AJIT_MODEL);
	modelDescription = `model ${AJIT_MODEL}`;
}
// Where a harness on this machine reaches an open agent. Beside the homes, not in them: they may be emptied at each start.
const socket = process.env.AJIT_SOCKET ? resolve(PROJECT, process.env.AJIT_SOCKET) : socketPath(join(PROJECT, '.proto-home', `${port}.sock`), `ajit-${port}`);
const { terminal, shell, agents, runtime } = createApp(caps, model, dirs, store, harnessesAt(socket));
// What an agent reads goes to its model. The scripted one runs here; a real
// one counts as off the machine unless the user says it is local.
agents.model = AJIT_MODEL && AJIT_MODEL_LOCATION !== 'local' ? 'external' : 'local';

const groupCount = grantableGroups(caps).length;
terminal.say(
	'system',
	`a-jit · ${caps.size} capabilities in ${groupCount} groups · ${modelDescription} · ${storeDescription}
Try:  /new @finance brave,finnhub
      @finance morning digest, potential catalysts
      /new @sysadmin host,nas
      @sysadmin show me what's going on with my computer and NAS
For a harness of your own, such as Claude Desktop:
      /new @claude host,nas open
Type /help for every command.`,
);

startHttp({ terminal, shell, port });
try {
	await openToHarnesses(socket, runtime, terminal);
} catch (err) {
	// The page still works without it.
	const reason = err instanceof Error ? err.message : String(err);
	terminal.say('system', `No harness can connect: ${socket} could not be listened at (${reason}). Set AJIT_SOCKET to a short path of your own.`);
}

/**
 * What the app remembers, and for how long. Without AJIT_STORE nothing lasts:
 * every start begins with empty homes and an empty store. With it, agents,
 * their rules, conversations and programs are there at the next start: the
 * store is that SQLite file, and the homes are left as they were.
 */
async function openStore(): Promise<{ store: Store; storeDescription: string }> {
	const configured = process.env.AJIT_STORE;
	if (!configured) {
		await rm(dirs.homes, { recursive: true, force: true });
		return { store: memoryStore(), storeDescription: 'nothing kept after a restart (set AJIT_STORE to keep it)' };
	}
	const path = resolve(PROJECT, configured);
	await mkdir(dirname(path), { recursive: true });
	const kept = sqliteStore(path);
	const agentNames = [...kept.agents.keys()];
	const found = agentNames.length > 0 ? `agents ${agentNames.map((name) => `@${name}`).join(', ')}` : 'no agents yet';
	return { store: kept, storeDescription: `kept in ${configured} (${found})` };
}

/**
 * Where capabilities come from: AJIT_CAPS, else your own caps/, else the
 * evals' fixed-data set, so a fresh clone has something to try.
 */
function capabilitiesDir(): { kind: 'configured' | 'own' | 'demo'; dir: string } {
	if (process.env.AJIT_CAPS) {
		return { kind: 'configured', dir: resolve(PROJECT, process.env.AJIT_CAPS) };
	}
	const own = join(PROJECT, 'caps');
	if (existsSync(own)) {
		return { kind: 'own', dir: own };
	}
	return { kind: 'demo', dir: join(PROJECT, 'evals', 'caps') };
}
