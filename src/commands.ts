import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_POLICY, PROGRAM_NAME, ROOT, dirs, programPath, type Rule, type Runtime } from '@ajit/core';
import type { Conversations } from './conversations.ts';
import { RESERVED_NAMES, type Terminal } from './terminal.ts';

// The shell: what the user types. A line that isn't a command is a message.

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

export class Shell {
  constructor(
    private readonly runtime: Runtime,
    private readonly terminal: Terminal,
    private readonly conversations: Conversations,
  ) {}

  private say(text: string) {
    this.terminal.say('system', text);
  }

  /**
   * A spoken line is always a message, never a command: a misheard phrase
   * mustn't change a policy or kill a view. "at finance …" addresses finance.
   */
  async spoken(line: string) {
    const text = line.trim();
    if (!text) return;
    const addressed = text.match(/^(?:at|@)\s*([a-z][a-z0-9-]*)[,.:]?\s+(.+)$/i);
    const name = addressed?.[1]!.toLowerCase();
    if (addressed && name && this.runtime.agents.has(name)) {
      this.terminal.say('user', `🎙 @${name} ${addressed[2]}`);
      return this.conversations.send(name, addressed[2]!);
    }
    this.terminal.say('user', `🎙 ${text}`);
    return this.conversations.route(text);
  }

  async command(line: string) {
    const { runtime, terminal } = this;
    const say = (text: string) => this.say(text);
    terminal.say('user', line);
    const [word = '', ...rest] = line.trim().split(/\s+/);

    if (word.startsWith('@')) {
      const name = word.slice(1);
      if (!runtime.agents.has(name)) return say(`No agent "${name}". Make one with: create agent ${name || '<name>'} <groups>`);
      const text = line.trim().slice(word.length).trim();
      if (text) this.conversations.send(name, text);
      return;
    }

    // Anything that isn't a command is a message for whichever agent fits.
    const isCommand =
      (word === 'help' && !rest.length) ||
      (word === 'create' && rest[0] === 'agent') ||
      ['agents', 'policy', 'ps', 'kill', 'clear', ''].includes(word) ||
      (['ls', 'cat'].includes(word) && (!rest.length || rest[0]!.startsWith('/'))) ||
      (word === 'run' && /^[\w-]+\/[\w-]+/.test(rest[0] ?? ''));
    if (!isCommand) return this.conversations.route(line.trim());

    const groups = () => [...new Set([...runtime.caps.values()].map((c) => c.group))];

    switch (word) {
      case 'help':
        return say(HELP);

      case 'create': {
        const [, name = '', groupList = ''] = rest;
        if (!PROGRAM_NAME.test(name)) return say('Usage: create agent <name> <group,group>');
        if (RESERVED_NAMES.has(name)) return say(`"${name}" is reserved: pick another name.`);
        if (runtime.agents.has(name)) return say(`"${name}" already exists.`);
        const known = new Set(groups());
        const wanted = groupList.split(',').filter(Boolean);
        if (!wanted.length) return say(`Give ${name} at least one group: create agent ${name} <group,group>. Groups: ${[...known].join(', ')}`);
        const unknown = wanted.filter((g) => !known.has(g));
        if (unknown.length) return say(`No such group: ${unknown.join(', ')}. Groups: ${[...known].join(', ')}`);
        runtime.agents.set(name, { name, groups: wanted, policy: { ...DEFAULT_POLICY } });
        const caps = runtime.capsFor(name);
        const changes = caps.filter((c) => c.invokable.effect !== 'none').map((c) => c.name);
        const outside = caps.filter((c) => c.invokable.external).map((c) => c.name);
        return say(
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
      }

      case 'agents': {
        if (!runtime.agents.size) return say('No agents yet. Try: create agent finance brave,finnapi');
        return say(
          [...runtime.agents.values()]
            .map((a) => `${a.name.padEnd(12)} ${a.groups.join(',').padEnd(20)} read ${a.policy.read}, read-sensitive ${a.policy.readSensitive}, mutating ${a.policy.mutating}`)
            .join('\n'),
        );
      }

      case 'policy': {
        const [name = '', rule, value] = rest;
        const agent = runtime.agents.get(name);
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
        if (path === '/caps') return say(groups().map((g) => `${g}/`).join('\n'));
        if (path.startsWith('/caps/')) {
          const group = path.slice(6);
          const caps = [...runtime.caps.values()].filter((c) => c.group === group);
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
        if (path === '/home') return say([...runtime.agents.keys()].map((a) => `${a}/`).join('\n') || '(empty)');
        if (path.startsWith('/home/')) {
          const files = await readdir(join(dirs().homes, path.slice(6))).catch(() => []);
          return say(files.filter((f) => f.endsWith('.ts')).join('\n') || '(empty)');
        }
        return say(`ls: ${path}: not found`);
      }

      case 'cat': {
        const path = rest[0] ?? '';
        const cap = path.match(/^\/caps\/([\w-]+\/[\w-]+?)(\.ts)?$/);
        if (cap) return say(this.describeCap(cap[1]!) ?? `cat: ${path}: not found`);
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
        if (!runtime.agents.has(owner) || !PROGRAM_NAME.test(name)) return say('Usage: run <agent>/<program> [json input]');
        let input: unknown;
        try {
          input = json.length ? JSON.parse(json.join(' ')) : undefined;
        } catch {
          return say('The input is not valid JSON.');
        }
        // The user is root: they see the error whatever it carries.
        const { values, timedOut, error } = await runtime.collect(ROOT, owner, name, input);
        if (error !== undefined) return say(`run: ${error instanceof Error ? error.message : String(error)}`);
        if (timedOut && values.length === 0) return say(`run: ${owner}/${name} gave nothing within 4 s.`);
        return terminal.json(`${owner}/${name}`, values.length === 1 ? values[0] : values);
      }

      case 'ps':
        return say([...terminal.live.values()].map((l) => `${l.id.padEnd(5)} ${l.who.padEnd(12)} ${l.title}`).join('\n') || 'Nothing is running.');

      case 'kill': {
        const live = terminal.live.get(rest[0] ?? '');
        if (!live) return say(`kill: no view ${rest[0] ?? ''}`);
        live.stop();
        return say(`Stopped ${live.id}.`);
      }

      default:
        // "clear" is handled by the page; an empty line does nothing.
        return;
    }
  }

  /** For `cat /caps/...`: the capability's flags and schema, as an agent sees it. */
  private describeCap(name: string): string | undefined {
    const cap = this.runtime.caps.get(name);
    if (!cap) return undefined;
    const { type, effect, sensitive, external, description } = cap.invokable;
    return `${description}\n${type} · effect ${effect} · ${sensitive ? 'sensitive' : 'not sensitive'} · ${external ? 'external' : 'local'}\n\n${cap.schemaSource}`;
  }
}
