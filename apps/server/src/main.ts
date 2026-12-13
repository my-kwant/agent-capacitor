import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import { openaiModel } from '@ajit/agents';
import { Runtime, configure, loadCaps } from '@ajit/core';
import { Shell } from './commands.ts';
import { Conversations } from './conversations.ts';
import { startHttp } from './http.ts';
import { scriptedModel } from './demo/scripted.ts';
import { Terminal } from './terminal.ts';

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
configure(dirs);

// Ephemeral: every start begins with empty homes.
await rm(dirs.homes, { recursive: true, force: true });

const caps = await loadCaps(dirs.caps);
if (capsSource.kind === 'demo') {
  console.log(`No caps/ folder: using the eval's demo capabilities, on fixed data (${capsSource.dir}).`);
}
const terminal = new Terminal();
const runtime = new Runtime(caps, terminal.runtimeUi);
const { AJIT_BASE_URL, AJIT_API_KEY, AJIT_MODEL } = process.env;
let model = scriptedModel();
let modelDescription = 'scripted model (set AJIT_MODEL for a real one)';
if (AJIT_MODEL) {
  const baseUrl = AJIT_BASE_URL || 'http://localhost:1234/v1';
  const apiKey = AJIT_API_KEY || 'lm-studio';
  model = openaiModel(baseUrl, apiKey, AJIT_MODEL);
  modelDescription = `model ${AJIT_MODEL}`;
}
const conversations = new Conversations(runtime, terminal, model);
const shell = new Shell(runtime, terminal, conversations);

const groupCount = new Set([...caps.values()].map((cap) => cap.group)).size;
terminal.say(
  'system',
  `a-jit · ${caps.size} capabilities in ${groupCount} groups · ${modelDescription}
Try:  create agent finance brave,finnhub
      @finance morning digest, potential catalysts
      create agent sysadmin host,nas
      @sysadmin show me what's going on with my computer and NAS
Type help for every command.`,
);

startHttp({ terminal, shell, port });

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
