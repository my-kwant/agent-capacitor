import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DEFAULT_POLICY, PROGRAM_NAME, USER, asAgent, dirs, programPath, type Action, type Agent, type Rule, type Runtime } from '@ajit/core';
import type { Conversations } from './conversations.ts';
import { RESERVED_NAMES, type Terminal } from './terminal.ts';

// The shell: what the user types. A line that isn't a command is a message.

const HELP = `commands
  create agent <name> <group,group>   make an agent that can use those capability groups
  <message>                           the right agent picks it up
  @<agent> <message>                  talk to one agent
  agents                              list agents and their policies
  policy @<agent> <rule> <value>      rules: read, read-sensitive (allow|ask|deny), mutating (allow|ask),
                                      send (ask|deny): private data to what leaves your network;
                                      clears what was set for single capabilities of that kind
  fresh @<agent>                      start its conversation over: it forgets what it read, so
                                      private data or outside text no longer makes its calls ask
  policy @<agent> <group/name> <read|change|send> <allow|ask|deny|default>
                                      for one capability or projection (group/name#projection);
                                      default removes it, so the agent's rule decides
  ls [path]                           /caps, /caps/<group>, /home/<agent>
  cat <path>                          a capability's schema, or a program's source
  run @<agent>/<program> [json]       run a program yourself, as root
  ps, kill <id>                       live views
  clear                               clear the screen`;

const POLICY_USAGE = 'Usage: policy @<agent> <read|read-sensitive|mutating|send> <allow|ask|deny>, or policy @<agent> <group/name> <read|change|send> <allow|ask|deny|default>';
const SEND_ASKS = 'Sending private data out asks at least: set it to ask or deny.';

/** The agent an "@<agent>" word names, or undefined: an agent is always referred to with "@". */
function agentNamed(word: string | undefined): string | undefined {
	if (!word?.startsWith('@')) {
		return undefined;
	}
	return word.slice(1);
}

function errorMessage(err: unknown): string {
	if (err instanceof Error) {
		return err.message;
	}
	return String(err);
}

export class Shell {
	constructor(
		private readonly runtime: Runtime,
		private readonly terminal: Terminal,
		private readonly conversations: Conversations,
	) { }

	private say(text: string) {
		this.terminal.say('system', text);
	}

	private groups(): string[] {
		const groupNames = [...this.runtime.caps.values()].map((cap) => cap.group);
		return [...new Set(groupNames)];
	}

	/**
	 * A spoken line is always a message, never a command: a misheard phrase
	 * mustn't change a policy or kill a view. "at finance …" addresses finance.
	 */
	async spoken(line: string) {
		const text = line.trim();
		if (!text) {
			return;
		}
		const addressed = text.match(/^(?:at|@)\s*([a-z][a-z0-9-]*)[,.:]?\s+(.+)$/i);
		if (addressed) {
			const agentName = addressed[1]!.toLowerCase();
			const message = addressed[2]!;
			if (this.runtime.agents.has(agentName)) {
				this.terminal.say('user', `🎙 @${agentName} ${message}`);
				return this.conversations.send(agentName, message);
			}
		}
		this.terminal.say('user', `🎙 ${text}`);
		return this.conversations.route(text);
	}

	async command(line: string) {
		this.terminal.say('user', line);
		const trimmed = line.trim();
		const [word = '', ...rest] = trimmed.split(/\s+/);

		if (word.startsWith('@')) {
			return this.sendToAgent(word.slice(1), trimmed.slice(word.length).trim());
		}
		// Anything that isn't a command is a message for whichever agent fits.
		if (!isCommand(word, rest)) {
			return this.conversations.route(trimmed);
		}

		switch (word) {
			case 'help':
				return this.say(HELP);
			case 'create':
				return this.createAgent(rest[1] ?? '', rest[2] ?? '');
			case 'agents':
				return this.listAgents();
			case 'fresh':
				return this.startFresh(agentNamed(rest[0]) ?? '');
			case 'policy':
				return this.setPolicy(agentNamed(rest[0]) ?? '', rest[1], rest[2], rest[3]);
			case 'ls':
				return this.list(rest[0] ?? '/');
			case 'cat':
				return this.show(rest[0] ?? '');
			case 'run':
				return this.runAsRoot(rest[0] ?? '', rest.slice(1));
			case 'ps':
				return this.listViews();
			case 'kill':
				return this.killView(rest[0] ?? '');
			default:
				// "clear" is handled by the page; an empty line does nothing.
				return;
		}
	}

	private sendToAgent(agentName: string, text: string) {
		if (!this.runtime.agents.has(agentName)) {
			return this.say(`No agent "${agentName}". Make one with: create agent ${agentName || '<name>'} <groups>`);
		}
		if (text) {
			this.conversations.send(agentName, text);
		}
	}

	private createAgent(name: string, groupList: string) {
		const { runtime } = this;
		if (!PROGRAM_NAME.test(name)) {
			return this.say('Usage: create agent <name> <group,group>');
		}
		if (RESERVED_NAMES.has(name)) {
			return this.say(`"${name}" is reserved: pick another name.`);
		}
		if (runtime.agents.has(name)) {
			return this.say(`"${name}" already exists.`);
		}

		const knownGroups = this.groups();
		const wantedGroups = groupList.split(',').filter(Boolean);
		if (wantedGroups.length === 0) {
			return this.say(`Give ${name} at least one group: create agent ${name} <group,group>. Groups: ${knownGroups.join(', ')}`);
		}
		const unknownGroups = wantedGroups.filter((group) => !knownGroups.includes(group));
		if (unknownGroups.length > 0) {
			return this.say(`No such group: ${unknownGroups.join(', ')}. Groups: ${knownGroups.join(', ')}`);
		}

		runtime.agents.set(name, { name, groups: wantedGroups, policy: { ...DEFAULT_POLICY } });

		const caps = runtime.capsFor(asAgent(runtime.agents.get(name)!));
		const capNames = caps.map((cap) => cap.name);
		const changingCaps = caps.filter((cap) => cap.invokable.effect !== 'none').map((cap) => cap.name);
		const externalCaps = caps.filter((cap) => cap.invokable.external).map((cap) => cap.name);

		const lines = [
			`Created ${name} with ${caps.length} capabilities: ${capNames.join(', ')}.`,
			'It reads non-sensitive output freely, asks before reading sensitive output, and asks before any change.',
		];
		if (changingCaps.length > 0 && externalCaps.length > 0) {
			lines.push(
				`Note: it can both make changes (${changingCaps.join(', ')}) and read outside content (${externalCaps.join(', ')}). Outside content could try to steer it.`,
			);
		}
		return this.say(lines.join('\n'));
	}

	private listAgents() {
		const agents = [...this.runtime.agents.values()];
		if (agents.length === 0) {
			return this.say('No agents yet. Try: create agent finance brave,finnhub');
		}
		const rows = agents.map((agent) => {
			const { read, readSensitive, mutating, send } = agent.policy;
			const groups = agent.groups.join(',');
			return `${agent.name.padEnd(12)} ${groups.padEnd(20)} read ${read}, read-sensitive ${readSensitive}, mutating ${mutating}, send ${send}${this.overridesText(agent.name)}`;
		});
		return this.say(rows.join('\n'));
	}

	private startFresh(agentName: string) {
		if (!this.runtime.agents.has(agentName)) {
			return this.say('Usage: fresh @<agent>');
		}
		if (this.conversations.startFresh(agentName) === 'busy') {
			return this.say(`${agentName} is working: try again when it is done.`);
		}
		return this.say(`${agentName} starts fresh: it remembers nothing of the conversation so far.`);
	}

	private setPolicy(agentName: string, rule: string | undefined, value: string | undefined, overrideValue: string | undefined) {
		const agent = this.runtime.agents.get(agentName);
		if (!agent) {
			return this.say(POLICY_USAGE);
		}
		if (!rule) {
			const { read, readSensitive, mutating, send } = agent.policy;
			return this.say(`${agentName}: read ${read}, read-sensitive ${readSensitive}, mutating ${mutating}, send ${send}${this.overridesText(agentName)}`);
		}
		if (rule.includes('/')) {
			return this.setOverride(agentName, rule, value, overrideValue);
		}

		const isReadRule = rule === 'read' || rule === 'read-sensitive';
		const isReadValue = value === 'allow' || value === 'ask' || value === 'deny';
		// Setting a rule starts it over: what was set for single capabilities of that kind goes too.
		if (rule === 'mutating' && (value === 'allow' || value === 'ask')) {
			agent.policy.mutating = value;
			this.runtime.overrides.clear(agentName, 'change');
		} else if (rule === 'send' && value === 'allow') {
			return this.say(SEND_ASKS);
		} else if (rule === 'send' && (value === 'ask' || value === 'deny')) {
			agent.policy.send = value;
			this.runtime.overrides.clear(agentName, 'send');
		} else if (isReadRule && isReadValue) {
			const policyKey = rule === 'read' ? 'read' : 'readSensitive';
			agent.policy[policyKey] = value as Rule;
			this.runtime.overrides.clear(agentName, 'read');
		} else {
			return this.say(POLICY_USAGE);
		}
		return this.say(`${agentName}: ${rule} ${value}${this.heldText(agent)}`);
	}

	/** What an agent's conversation already holds, which a tighter rule doesn't take back. */
	private heldText(agent: Agent): string {
		const context = this.runtime.contextOf(agent);
		if (context.sources.size === 0) {
			return '';
		}
		return `. Its conversation still holds what it read from ${[...context.sources].sort().join(', ')}: fresh @${agent.name} starts it over.`;
	}

	/** A rule for one capability or projection, before the agent's own. "default" removes it. */
	private setOverride(agentName: string, target: string, action: string | undefined, value: string | undefined) {
		const subjectName = target.replace(/^\/?caps\//, '');
		const [capName = '', projectionName] = subjectName.split('#');
		const cap = this.runtime.caps.get(capName);
		if (!cap || (projectionName !== undefined && !(projectionName in cap.projections))) {
			return this.say(`No capability or projection "${subjectName}". See: ls /caps`);
		}
		const isAction = action === 'read' || action === 'change' || action === 'send';
		const isValue = value === 'allow' || value === 'ask' || value === 'deny' || value === 'default';
		if (!isAction || !isValue) {
			return this.say(POLICY_USAGE);
		}
		if (action !== 'read' && projectionName !== undefined) {
			return this.say(`A projection is only read: set "${action}" on its capability.`);
		}
		if (action === 'send' && value === 'allow') {
			return this.say(SEND_ASKS);
		}
		this.runtime.overrides.set(agentName, subjectName, action as Action, value === 'default' ? undefined : (value as Rule));
		const agent = this.runtime.agents.get(agentName)!;
		const now = this.runtime.decide(agent, subjectName, action as Action);
		const floor = value === 'allow' && now !== 'allow' ? ` It still asks: ${subjectName} asks before every run.` : '';
		return this.say(`${agentName}: ${subjectName} ${action} ${value}, so it is now ${now}.${floor}`);
	}

	/** What was set for an agent's single capabilities, after its policy; empty when nothing was. */
	private overridesText(agentName: string): string {
		const rows = this.runtime.overrides.list(agentName);
		if (rows.length === 0) {
			return '';
		}
		return `; ${rows.map(({ subject, action, rule }) => `${subject} ${action} ${rule}`).join(', ')}`;
	}

	private async list(rawPath: string) {
		const path = rawPath.replace(/\/+$/, '') || '/';

		if (path === '/') {
			return this.say('caps/\nhome/');
		}
		if (path === '/caps') {
			return this.say(this.groups().map((group) => `${group}/`).join('\n'));
		}
		if (path.startsWith('/caps/')) {
			return this.listGroup(path, path.slice('/caps/'.length));
		}
		if (path === '/home') {
			const homes = [...this.runtime.agents.keys()].map((agentName) => `${agentName}/`);
			return this.say(homes.join('\n') || '(empty)');
		}
		if (path.startsWith('/home/')) {
			const agentName = path.slice('/home/'.length);
			const files = await readdir(join(dirs().homes, agentName)).catch(() => []);
			const programs = files.filter((file) => file.endsWith('.ts'));
			return this.say(programs.join('\n') || '(empty)');
		}
		return this.say(`ls: ${path}: not found`);
	}

	private listGroup(path: string, group: string) {
		const caps = [...this.runtime.caps.values()].filter((cap) => cap.group === group);
		if (caps.length === 0) {
			return this.say(`ls: ${path}: no such group`);
		}
		const rows = caps.map((cap) => {
			const { effect, sensitive, description } = cap.invokable;
			const type = cap.many ? 'stream' : 'request';
			const shortName = cap.name.split('/')[1]!;
			const effectColumn = effect === 'none' ? '' : effect;
			const sensitiveColumn = sensitive ? 'sensitive' : '';
			return `${shortName.padEnd(12)} ${type.padEnd(8)} ${effectColumn.padEnd(10)} ${sensitiveColumn.padEnd(10)} ${description}`;
		});
		return this.say(rows.join('\n'));
	}

	private async show(path: string) {
		const capMatch = path.match(/^\/caps\/([\w-]+\/[\w-]+?)(\.ts)?$/);
		if (capMatch) {
			const description = this.describeCap(capMatch[1]!);
			return this.say(description ?? `cat: ${path}: not found`);
		}
		const programMatch = path.match(/^\/home\/([\w-]+)\/([\w-]+?)(\.ts)?$/);
		if (programMatch) {
			const owner = programMatch[1]!;
			const programName = programMatch[2]!;
			const source = await readFile(programPath(owner, programName), 'utf8').catch(() => undefined);
			return this.say(source ?? `cat: ${path}: not found`);
		}
		return this.say(`cat: ${path}: not found`);
	}

	private async runAsRoot(target: string, jsonWords: string[]) {
		const [ownerWord, name = ''] = target.replace(/\.ts$/, '').split('/');
		const owner = agentNamed(ownerWord) ?? '';
		if (!this.runtime.agents.has(owner) || !PROGRAM_NAME.test(name)) {
			return this.say('Usage: run @<agent>/<program> [json input]');
		}
		let input: unknown;
		try {
			if (jsonWords.length > 0) {
				input = JSON.parse(jsonWords.join(' '));
			}
		} catch {
			return this.say('The input is not valid JSON.');
		}

		const run = await this.runtime.collect({ who: USER, owner, name, input });
		// The user is root: they see the error whatever it carries.
		if (run.ending.kind === 'failed') {
			return this.say(`run: ${errorMessage(run.ending.error)}`);
		}
		if (run.ending.kind === 'timed-out' && run.values.length === 0) {
			return this.say(`run: ${owner}/${name} gave nothing within 4 s.`);
		}
		const output = run.values.length === 1 ? run.values[0] : run.values;
		return this.terminal.json(`${owner}/${name}`, output);
	}

	private listViews() {
		const rows = [...this.terminal.live.values()].map((view) => `${view.id.padEnd(5)} ${view.who.padEnd(12)} ${view.title}`);
		return this.say(rows.join('\n') || 'Nothing is running.');
	}

	private killView(id: string) {
		const view = this.terminal.live.get(id);
		if (!view) {
			return this.say(`kill: no view ${id}`);
		}
		view.stop();
		return this.say(`Stopped ${view.id}.`);
	}

	/** For `cat /caps/...`: the capability's flags and schema, as an agent sees it. */
	private describeCap(name: string): string | undefined {
		const cap = this.runtime.caps.get(name);
		if (!cap) {
			return undefined;
		}
		const { effect, sensitive, external, description } = cap.invokable;
		const type = cap.many ? 'stream' : 'request';
		const sensitivity = sensitive ? 'sensitive' : 'not sensitive';
		const reach = external ? 'external' : 'local';
		return `${description}\n${type} · effect ${effect} · ${sensitivity} · ${reach}\n\n${cap.schemaSource}`;
	}
}

/** Whether a line starting with `word` is a shell command rather than a message. */
function isCommand(word: string, rest: string[]): boolean {
	const firstArgument = rest[0];
	if (word === 'help') {
		return rest.length === 0;
	}
	if (word === 'create') {
		return firstArgument === 'agent';
	}
	// A command that names an agent names it with "@": "fresh ideas for dinner"
	// and "policy for my car" are messages. Alone, it is a command, to show its usage.
	if (word === 'fresh') {
		return rest.length === 0 || (rest.length === 1 && firstArgument!.startsWith('@'));
	}
	if (word === 'policy') {
		return firstArgument === undefined || firstArgument.startsWith('@');
	}
	if (['agents', 'ps', 'kill', 'clear', ''].includes(word)) {
		return true;
	}
	if (word === 'ls' || word === 'cat') {
		return firstArgument === undefined || firstArgument.startsWith('/');
	}
	if (word === 'run') {
		return /^@[\w-]+\/[\w-]+/.test(firstArgument ?? '');
	}
	return false;
}
