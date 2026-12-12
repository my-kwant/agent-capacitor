import { readFile, readdir } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { converse, describeCap, type Message, type Model } from './agent.ts';
import { HOMES, PROGRAM_NAME, programPath } from './programs.ts';
import { DEFAULT_POLICY, ROOT, type Rule, type Session } from './session.ts';

const PAGE = join(dirname(fileURLToPath(import.meta.url)), 'page.html');

const HELP = `commands
  create agent <name> <group,group>   make an agent that can use those capability groups
  @<agent> <message>                  talk to an agent
  agents                              list agents and their policies
  policy <agent> <rule> <value>       rules: read, read-sensitive (allow|ask|deny), mutating (allow|ask)
  ls [path]                           /caps, /caps/<group>, /home/<agent>
  cat <path>                          a capability's schema, or a program's source
  run <agent>/<program> [json]        run a program yourself, as root
  ps, kill <id>                       live views
  clear                               clear the screen`;

export function startServer(session: Session, model: Model, port: number) {
  const histories = new Map<string, Message[]>();
  const busy = new Set<string>();
  const say = (text: string) => session.say('system', text);

  async function command(line: string) {
    session.emit({ kind: 'line', who: 'user', text: line });
    const [word = '', ...rest] = line.trim().split(/\s+/);

    if (word.startsWith('@')) {
      const name = word.slice(1);
      const agent = session.agents.get(name);
      if (!agent) return say(`No agent "${name}". Make one with: create agent ${name || '<name>'} <groups>`);
      if (busy.has(name)) return say(`${name} is still working.`);
      const text = line.trim().slice(word.length).trim();
      if (!text) return;
      busy.add(name);
      if (!histories.has(name)) histories.set(name, [{ role: 'system', content: '' }]);
      void converse(session, model, agent, histories.get(name)!, text).finally(() => busy.delete(name));
      return;
    }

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
          const files = await readdir(join(HOMES, path.slice(6))).catch(() => []);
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
        try {
          const { values } = await session.collect(ROOT, owner, name, input);
          session.emit({ kind: 'json', id: `r${Date.now()}`, title: `${owner}/${name}`, value: values.length === 1 ? values[0] : values });
        } catch (err) {
          say(`run: ${err instanceof Error ? err.message : String(err)}`);
        }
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
        return say(`Unknown command "${word}". Type help.`);
    }
  }

  const server = createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(await readFile(PAGE));
      }
      if (req.method === 'GET' && req.url === '/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        const unsubscribe = session.subscribe((event) => res.write(`data: ${JSON.stringify(event)}\n\n`));
        req.on('close', unsubscribe);
        return;
      }
      if (req.method === 'POST' && req.url === '/input') {
        const { line } = JSON.parse(await body(req)) as { line: string };
        res.writeHead(204).end();
        await command(String(line ?? ''));
        return;
      }
      if (req.method === 'POST' && req.url === '/answer') {
        const { id, answer } = JSON.parse(await body(req)) as { id: string; answer: string };
        session.answer(String(id), String(answer));
        return res.writeHead(204).end();
      }
      res.writeHead(404).end();
    } catch (err) {
      console.error(err);
      if (!res.headersSent) res.writeHead(500).end();
    }
  });
  server.listen(port, '127.0.0.1');
  return server;
}

async function body(req: IncomingMessage): Promise<string> {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 1_000_000) throw new Error('Too large.');
  }
  return text;
}
