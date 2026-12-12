import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { loadEnvFile } from 'node:process';
import { openaiModel } from '@ajit/agents';
import { Runtime, configure, loadCaps } from '@ajit/core';
import { Shell } from './commands.ts';
import { Conversations } from './conversations.ts';
import { startHttp } from './http.ts';
import { scriptedModel } from './scripted.ts';
import { Terminal } from './terminal.ts';

// Wires a-jit together: the kernel, the terminal it reports to, the agents'
// conversations, the shell, and the HTTP server that carries the page.

try {
  loadEnvFile();
} catch {}

const PROJECT = join(import.meta.dirname, '..');
const port = Number(process.env.AJIT_PROTO_PORT || 4321);
// One home directory per port, so two servers can't wipe each other's programs.
const dirs = { caps: join(PROJECT, 'caps'), homes: join(PROJECT, '.proto-home', String(port)) };
configure(dirs);

// Ephemeral: every start begins with empty homes.
await rm(dirs.homes, { recursive: true, force: true });

const caps = await loadCaps(dirs.caps);
const terminal = new Terminal();
const runtime = new Runtime(caps, terminal.runtimeUi);
const { AJIT_BASE_URL, AJIT_API_KEY, AJIT_MODEL } = process.env;
const model = AJIT_MODEL ? openaiModel(AJIT_BASE_URL || 'http://localhost:1234/v1', AJIT_API_KEY || 'lm-studio', AJIT_MODEL) : scriptedModel();
const conversations = new Conversations(runtime, terminal, model);
const shell = new Shell(runtime, terminal, conversations);

terminal.say(
  'system',
  `a-jit · ${caps.size} capabilities in ${new Set([...caps.values()].map((c) => c.group)).size} groups · ${AJIT_MODEL ? `model ${AJIT_MODEL}` : 'scripted model (set AJIT_MODEL for a real one)'}
Try:  create agent finance brave,finnapi
      @finance morning digest, potential catalysts
      create agent sysadmin host,nas
      @sysadmin show me what's going on with my computer and NAS
Type help for every command.`,
);

startHttp({ terminal, shell, port });
