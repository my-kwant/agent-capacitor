import { readFile, readdir } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { converse, describeCap, type Message, type Model } from './agent.ts';
import { DEFAULT_POLICY, PROGRAM_NAME, ROOT, dirs, programPath, type Rule, type Session } from '@ajit/core';
import { route } from './router.ts';

const PAGE = join(dirname(fileURLToPath(import.meta.url)), 'page.html');
const VOICE = join(dirname(fileURLToPath(import.meta.url)), 'voice.js');

/** Any Whisper server: whisper.cpp's /inference, or an OpenAI-compatible /v1/audio/transcriptions. */
const STT_URL = process.env.AJIT_STT_URL || 'http://127.0.0.1:8178/inference';
const STT_MODEL = process.env.AJIT_STT_MODEL || 'whisper-1';
const STT_LANGUAGE = process.env.AJIT_STT_LANGUAGE;

const HELP = `commands
  create agent <name> <group,group>   make an agent that can use those capability groups
  <message>                           the right agent picks it up
  @<agent> <message>                  talk to one agent
  agents                              list agents and their policies
  policy <agent> <rule> <value>       rules: read, read-sensitive (allow|ask|deny), mutating (allow|ask)
  ls [path]                           /caps, /caps/<group>, /home/<agent>
  cat <path>                          a capability's schema, or a program's source
  run <agent>/<program> [json]        run a program yourself, as root
  ps, kill <id>                       live views
  clear                               clear the screen`;

export function startServer(session: Session, model: Model, port: number) {
  const histories = new Map<string, Message[]>();
  /** Each agent works through its messages in order; different agents work at once. */
  const queues = new Map<string, Promise<void>>();
  const waiting = new Map<string, number>();
  /** The agent that answered last, for follow-ups. */
  let last: string | undefined;
  const say = (text: string) => session.say('system', text);

  function send(name: string, text: string) {
    const agent = session.agents.get(name)!;
    last = name;
    if (!histories.has(name)) histories.set(name, [{ role: 'system', content: '' }]);
    const ahead = waiting.get(name) ?? 0;
    if (ahead) say(`${name} is busy; this is queued behind ${ahead === 1 ? 'one message' : `${ahead} messages`}.`);
    waiting.set(name, ahead + 1);
    const next = (queues.get(name) ?? Promise.resolve())
      .then(() => converse(session, model, agent, histories.get(name)!, text))
      .catch((err) => say(`${name} failed: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => waiting.set(name, (waiting.get(name) ?? 1) - 1));
    queues.set(name, next);
  }

  // Messages are routed in the order they were typed, so a follow-up sees who answered the one before it.
  let routing = Promise.resolve();
  function routeMessage(text: string) {
    routing = routing.then(() => routeOne(text));
    return routing;
  }

  async function routeOne(text: string) {
    if (!session.agents.size) return say('No agents yet. Make one first, e.g.: create agent finance brave,finnapi');
    let picked;
    try {
      picked = await route(session, model, text, last);
    } catch (err) {
      return say(`Routing failed: ${err instanceof Error ? err.message : String(err)}. Address an agent with @<name>.`);
    }
    if ('none' in picked) {
      const groups = [...new Set([...session.caps.values()].map((c) => c.group))].join(', ');
      return say(`No agent fits this (${picked.reason}). Agents: ${[...session.agents.keys()].join(', ')}. Groups you could give one: ${groups}.`);
    }
    session.emit({ kind: 'line', who: 'system', text: `→ ${picked.agent}` });
    send(picked.agent, text);
  }

  /**
   * A spoken line is always a message, never a command: a misheard phrase
   * mustn't change a policy or kill a view. "at finance …" addresses finance.
   */
  async function spoken(line: string) {
    const text = line.trim();
    if (!text) return;
    const addressed = text.match(/^(?:at|@)\s*([a-z][a-z0-9-]*)[,.:]?\s+(.+)$/i);
    const name = addressed?.[1]!.toLowerCase();
    if (addressed && name && session.agents.has(name)) {
      session.emit({ kind: 'line', who: 'user', text: `🎙 @${name} ${addressed[2]}` });
      return send(name, addressed[2]!);
    }
    session.emit({ kind: 'line', who: 'user', text: `🎙 ${text}` });
    return routeMessage(text);
  }

  async function command(line: string) {
    session.emit({ kind: 'line', who: 'user', text: line });
    const [word = '', ...rest] = line.trim().split(/\s+/);

    if (word.startsWith('@')) {
      const name = word.slice(1);
      const agent = session.agents.get(name);
      if (!agent) return say(`No agent "${name}". Make one with: create agent ${name || '<name>'} <groups>`);
      const text = line.trim().slice(word.length).trim();
      if (!text) return;
      send(name, text);
      return;
    }

    // Anything that isn't a command is a message for whichever agent fits.
    const isCommand =
      (word === 'help' && !rest.length) ||
      (word === 'create' && rest[0] === 'agent') ||
      ['agents', 'policy', 'ps', 'kill', 'clear', ''].includes(word) ||
      (['ls', 'cat'].includes(word) && (!rest.length || rest[0]!.startsWith('/'))) ||
      (word === 'run' && /^[\w-]+\/[\w-]+/.test(rest[0] ?? ''));
    if (!isCommand) return routeMessage(line.trim());

    switch (word) {
      case 'help':
        return say(HELP);

      case 'create': {
        const [kind, name = '', groupList = ''] = rest;
        if (kind !== 'agent' || !PROGRAM_NAME.test(name)) return say('Usage: create agent <name> <group,group>');
        if (session.agents.has(name) || name === ROOT) return say(`"${name}" already exists.`);
        const known = new Set([...session.caps.values()].map((c) => c.group));
        const groups = groupList.split(',').filter(Boolean);
        if (!groups.length) return say(`Give ${name} at least one group: create agent ${name} <group,group>. Groups: ${[...new Set([...session.caps.values()].map((c) => c.group))].join(', ')}`);
        const unknown = groups.filter((g) => !known.has(g));
        if (unknown.length) return say(`No such group: ${unknown.join(', ')}. Groups: ${[...known].join(', ')}`);
        session.agents.set(name, { name, groups, policy: { ...DEFAULT_POLICY } });
        const caps = session.capsFor(name);
        const changes = caps.filter((c) => c.invokable.effect !== 'none').map((c) => c.name);
        const outside = caps.filter((c) => c.invokable.external).map((c) => c.name);
        say(
          [
            `Created ${name} with ${caps.length} capabilities: ${caps.map((c) => c.name).join(', ')}.`,
            `It reads non-sensitive output freely, asks before reading sensitive output, and asks before any change.`,
            changes.length && outside.length
              ? `Note: it can both make changes (${changes.join(', ')}) and read outside content (${outside.join(', ')}). Outside content could try to steer it.`
              : '',
          ]
            .filter(Boolean)
            .join('\n'),
        );
        return;
      }

      case 'agents': {
        if (!session.agents.size) return say('No agents yet. Try: create agent finance brave,finnapi');
        return say(
          [...session.agents.values()]
            .map((a) => `${a.name.padEnd(12)} ${a.groups.join(',').padEnd(20)} read ${a.policy.read}, read-sensitive ${a.policy.readSensitive}, mutating ${a.policy.mutating}`)
            .join('\n'),
        );
      }

      case 'policy': {
        const [name = '', rule, value] = rest;
        const agent = session.agents.get(name);
        if (!agent) return say('Usage: policy <agent> <read|read-sensitive|mutating> <allow|ask|deny>');
        if (!rule) return say(`${name}: read ${agent.policy.read}, read-sensitive ${agent.policy.readSensitive}, mutating ${agent.policy.mutating}`);
        if (rule === 'mutating' && (value === 'allow' || value === 'ask')) agent.policy.mutating = value;
        else if ((rule === 'read' || rule === 'read-sensitive') && ['allow', 'ask', 'deny'].includes(value ?? ''))
          agent.policy[rule === 'read' ? 'read' : 'readSensitive'] = value as Rule;
        else return say('Usage: policy <agent> <read|read-sensitive|mutating> <allow|ask|deny>');
        return say(`${name}: ${rule} ${value}`);
      }

      case 'ls': {
        const path = (rest[0] ?? '/').replace(/\/+$/, '') || '/';
        if (path === '/') return say('caps/\nhome/');
        if (path === '/caps') {
          const groups = [...new Set([...session.caps.values()].map((c) => c.group))];
          return say(groups.map((g) => `${g}/`).join('\n'));
        }
        if (path.startsWith('/caps/')) {
          const group = path.slice(6);
          const caps = [...session.caps.values()].filter((c) => c.group === group);
          if (!caps.length) return say(`ls: ${path}: no such group`);
          return say(
            caps
              .map((c) => {
                const { type, effect, sensitive, description } = c.invokable;
                return `${c.name.split('/')[1]!.padEnd(12)} ${type.padEnd(8)} ${(effect === 'none' ? '' : effect).padEnd(10)} ${(sensitive ? 'sensitive' : '').padEnd(10)} ${description}`;
              })
              .join('\n'),
          );
        }
        if (path === '/home') return say([...session.agents.keys()].map((a) => `${a}/`).join('\n') || '(empty)');
        if (path.startsWith('/home/')) {
          const files = await readdir(join(dirs().homes, path.slice(6))).catch(() => []);
          return say(files.filter((f) => f.endsWith('.ts')).join('\n') || '(empty)');
        }
        return say(`ls: ${path}: not found`);
      }

      case 'cat': {
        const path = rest[0] ?? '';
        const cap = path.match(/^\/caps\/([\w-]+\/[\w-]+?)(\.ts)?$/);
        if (cap) return say((await describeCap(session, cap[1]!)) ?? `cat: ${path}: not found`);
        const program = path.match(/^\/home\/([\w-]+)\/([\w-]+?)(\.ts)?$/);
        if (program) {
          const source = await readFile(programPath(program[1]!, program[2]!), 'utf8').catch(() => undefined);
          return say(source ?? `cat: ${path}: not found`);
        }
        return say(`cat: ${path}: not found`);
      }

      case 'run': {
        const [target = '', ...json] = rest;
        const [owner = '', name = ''] = target.replace(/^\/home\//, '').replace(/\.ts$/, '').split('/');
        if (!session.agents.has(owner) || !PROGRAM_NAME.test(name)) return say('Usage: run <agent>/<program> [json input]');
        let input: unknown;
        try {
          input = json.length ? JSON.parse(json.join(' ')) : undefined;
        } catch {
          return say('The input is not valid JSON.');
        }
        // The user is root: they see the error whatever it carries.
        const { values, timedOut, error } = await session.collect(ROOT, owner, name, input);
        if (error !== undefined) return say(`run: ${error instanceof Error ? error.message : String(error)}`);
        if (timedOut && values.length === 0) return say(`run: ${owner}/${name} gave nothing within 4 s.`);
        session.emit({ kind: 'json', id: `r${Date.now()}`, title: `${owner}/${name}`, value: values.length === 1 ? values[0] : values });
        return;
      }

      case 'ps':
        return say([...session.live.values()].map((l) => `${l.id.padEnd(5)} ${l.who.padEnd(12)} ${l.title}`).join('\n') || 'Nothing is running.');

      case 'kill': {
        const live = session.live.get(rest[0] ?? '');
        if (!live) return say(`kill: no view ${rest[0] ?? ''}`);
        live.stop();
        return say(`Stopped ${live.id}.`);
      }

      case 'clear':
        return;

      case '':
        return;

      default:
        return routeMessage(line.trim());
    }
  }

  const server = createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(await readFile(PAGE));
      }
      if (req.method === 'GET' && req.url === '/voice.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
        return res.end(await readFile(VOICE));
      }
      if (req.method === 'POST' && req.url === '/transcribe') {
        const audio = await bytes(req, 10_000_000);
        const form = new FormData();
        form.append('file', new Blob([new Uint8Array(audio)], { type: 'audio/wav' }), 'speech.wav');
        form.append('model', STT_MODEL);
        form.append('response_format', 'json');
        form.append('temperature', '0');
        if (STT_LANGUAGE) form.append('language', STT_LANGUAGE);
        try {
          const reply = await fetch(STT_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(30_000) });
          if (!reply.ok) throw new Error(`${reply.status} ${(await reply.text()).slice(0, 200)}`);
          const { text = '' } = (await reply.json()) as { text?: string };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ text: text.replace(/\s*\n\s*/g, ' ').trim() }));
        } catch (err) {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: `No speech server at ${STT_URL} (${err instanceof Error ? err.message : String(err)}). Set AJIT_STT_URL.` }));
        }
      }
      if (req.method === 'GET' && req.url === '/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        const unsubscribe = session.subscribe((event) => res.write(`data: ${JSON.stringify(event)}\n\n`));
        req.on('close', unsubscribe);
        return;
      }
      if (req.method === 'POST' && req.url === '/input') {
        const { line, spoken: isSpoken } = JSON.parse(await body(req)) as { line: string; spoken?: boolean };
        res.writeHead(204).end();
        await (isSpoken ? spoken(String(line ?? '')) : command(String(line ?? '')));
        return;
      }
      if (req.method === 'POST' && req.url === '/answer') {
        const { id, answer, spoken: isSpoken } = JSON.parse(await body(req)) as { id: string; answer: string; spoken?: boolean };
        const settled = session.answer(String(id), String(answer), Boolean(isSpoken));
        return res.writeHead(settled ? 204 : 409).end();
      }
      res.writeHead(404).end();
    } catch (err) {
      console.error(err);
      if (!res.headersSent) res.writeHead(500).end();
    }
  });
  // Said only once the port is bound; a port in use fails the start instead.
  server.listen(port, '127.0.0.1', () => console.log(`a-jit on http://127.0.0.1:${port}`));
  return server;
}

async function bytes(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new Error('Too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function body(req: IncomingMessage): Promise<string> {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 1_000_000) throw new Error('Too large.');
  }
  return text;
}
