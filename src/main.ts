import { rm } from 'node:fs/promises';
import { loadEnvFile } from 'node:process';
import { scriptedModel, openaiModel } from './models.ts';
import { CAPS_DIR, HOMES } from './programs.ts';
import { loadCaps } from './registry.ts';
import { startServer } from './server.ts';
import { Session } from './session.ts';

try {
  loadEnvFile();
} catch {}

// Ephemeral: every start begins with empty homes.
await rm(HOMES, { recursive: true, force: true });

const caps = await loadCaps(CAPS_DIR);
const session = new Session(caps);
const { AJIT_BASE_URL, AJIT_API_KEY, AJIT_MODEL } = process.env;
const model = AJIT_MODEL ? openaiModel(AJIT_BASE_URL || 'http://localhost:1234/v1', AJIT_API_KEY || 'lm-studio', AJIT_MODEL) : scriptedModel();
const port = Number(process.env.AJIT_PROTO_PORT || 4321);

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
console.log(`a-jit proto on http://127.0.0.1:${port}`);
