import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { loadEnvFile } from 'node:process';
import { scriptedModel, openaiModel } from './models.ts';
import { configure, loadCaps, Session } from '@ajit/core';
import { startServer } from './server.ts';

try {
  loadEnvFile();
} catch {}

const ROOT = join(import.meta.dirname, '..');
const port = Number(process.env.AJIT_PROTO_PORT || 4321);
// One home directory per port, so two servers can't wipe each other's programs.
const dirs = { caps: join(ROOT, 'caps'), homes: join(ROOT, '.proto-home', String(port)) };
configure(dirs);

// Ephemeral: every start begins with empty homes.
await rm(dirs.homes, { recursive: true, force: true });

const caps = await loadCaps(dirs.caps);
const session = new Session(caps);
const { AJIT_BASE_URL, AJIT_API_KEY, AJIT_MODEL } = process.env;
const model = AJIT_MODEL ? openaiModel(AJIT_BASE_URL || 'http://localhost:1234/v1', AJIT_API_KEY || 'lm-studio', AJIT_MODEL) : scriptedModel();

session.say(
  'system',
  `a-jit · ${caps.size} capabilities in ${new Set([...caps.values()].map((c) => c.group)).size} groups · ${AJIT_MODEL ? `model ${AJIT_MODEL}` : 'scripted model (set AJIT_MODEL for a real one)'}
Try:  create agent finance brave,finnapi
      @finance morning digest, potential catalysts
      create agent sysadmin host,nas
      @sysadmin show me what's going on with my computer and NAS
Type help for every command.`,
);

startServer(session, model, port);
