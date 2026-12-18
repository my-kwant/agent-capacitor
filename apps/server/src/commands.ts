import { CAPS_PREFIX, CONTAINED, OPEN, PROGRAM_NAME, USER, collect, declassifierRefText, grantableGroups, parseCapabilityRef, sourceText, targetLabel, withoutCapsPrefix, type Action, type Agent, type Agents, type Rule, type Gate, type Triggers } from '@ajit/core';
import { KIND } from '@ajit/runtime';
import type { Conversations } from './conversations.ts';
import { RESERVED_NAMES, type Terminal } from './terminal.ts';

// The shell: what the user types. Three kinds of line, told apart by their
// first character and nothing else:
//   /<command> …    a command
//   @<agent> …      a message for that agent
//   anything else   a message for whichever agent fits
//
// One name per thing, wherever it appears: an agent is "@<agent>", one of its
// programs "@<agent>/<program>", a capability "caps/<group>/<name>" as a
// program imports it, and a projection "caps/<group>/<name>#<projection>".

const HELP = `Type a message and the right agent picks it up; @<agent> <message> talks to one.
Commands start with "/":
  /new @<agent> <group,group> [open]
                                  make an agent that can use those capability groups.
                                  "open": a harness of your own drives it, such as Claude Desktop,
                                  not the model here. It asks before every change
  /agents                         agents, their rules, and rules set for single capabilities
  /connect @<agent>               how to connect a harness to an open agent
  /fresh @<agent>                 start its conversation over: it forgets what it read, so
                                  private data or outside text no longer makes its calls ask.
                                  Programs it wrote from them still do
  /allow, /ask, /deny @<agent> <read|change|send> [sensitive | caps/<group>/<name>]
                                  the agent's rule for reads, sensitive reads (read sensitive),
                                  changes, or sending private data off your network.
                                  With a capability or projection, the rule for that one alone
  /reset @<agent> caps/<group>/<name>[#~<program>]
                                  remove the rules set for that capability, or only what
                                  the agent's own program may make of it for the agent
  /ls [caps | caps/<group> | @<agent>]
                                  capability groups, a group's capabilities, an agent's programs
  /cat caps/<group>/<name> | @<agent>/<program>
                                  a capability's schema, or a program's source
  /run @<agent>/<program> [json]  run a program yourself
  /views, /stop <id>              live views
  /triggers, /detach <id>         programs agents have attached, which go on without them
  /clear                          clear the screen`;

const RULE_USAGE = 'Usage: /allow, /ask or /deny @<agent> <read|change|send> [sensitive | caps/<group>/<name>]';
const SEND_ASKS = 'Sending private data out asks at least: use /ask or /deny.';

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

/** Where a harness reaches an open agent, as far as the shell has to say. */
export type Harnesses = {
	/** What the user is told to do to connect one to `agent`. */
	howToConnect(agent: string): string;
};

const NO_HARNESSES: Harnesses = { howToConnect: () => 'Nothing here listens for a harness.' };

export class Shell {
	constructor(
		private readonly gate: Gate,
		private readonly agents: Agents,
		private readonly terminal: Terminal,
		private readonly conversations: Conversations,
		private readonly triggers: Triggers,
		private readonly harnesses: Harnesses = NO_HARNESSES,
	) { }

	private say(text: string) {
		this.terminal.say('system', text);
	}

	/** Every group, with the one that comes with a-jit. */
	private groups(): string[] {
		const groupNames = [...this.gate.caps.values()].map((cap) => cap.group);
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
			if (this.agents.has(agentName)) {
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
		if (!trimmed) {
			return;
		}
		const [word = '', ...rest] = trimmed.split(/\s+/);

		if (word.startsWith('@')) {
			return this.sendToAgent(word.slice(1), trimmed.slice(word.length).trim());
		}
		if (!word.startsWith('/')) {
			return this.conversations.route(trimmed);
		}

		switch (word) {
			case '/help':
				return this.say(HELP);
			case '/new':
				return this.createAgent(agentNamed(rest[0]), rest[1] ?? '', rest[2]);
			case '/agents':
				return this.listAgents();
			case '/connect':
				return this.connect(agentNamed(rest[0]) ?? '');
			case '/fresh':
				return this.startFresh(agentNamed(rest[0]) ?? '');
			case '/allow':
			case '/ask':
			case '/deny':
				return this.setRule(word.slice(1) as Rule, agentNamed(rest[0]) ?? '', rest[1], rest[2]);
			case '/reset':
				return this.resetCapability(agentNamed(rest[0]) ?? '', withoutCapsPrefix(rest[1]));
			case '/ls':
				return this.list(rest[0]);
			case '/cat':
				return this.show(rest[0] ?? '');
			case '/run':
				return this.runAsUser(rest[0] ?? '', rest.slice(1));
			case '/views':
				return this.listViews();
			case '/stop':
				return this.stopView(rest[0] ?? '');
			case '/triggers':
				return this.listTriggers();
			case '/detach':
				return this.detach(rest[0] ?? '');
			case '/clear':
				// Handled by the page.
				return;
			default:
				return this.say(`No command "${word}". /help lists them.`);
		}
	}

	private sendToAgent(agentName: string, text: string) {
		if (!this.agents.has(agentName)) {
			return this.say(`No agent "${agentName}". Make one with: /new @${agentName || '<agent>'} <group,group>`);
		}
		if (text) {
			this.conversations.send(agentName, text);
		}
	}

	private createAgent(name: string | undefined, groupList: string, kind?: string) {
		const { agents } = this;
		if (name === undefined || !PROGRAM_NAME.test(name) || (kind !== undefined && kind !== 'open')) {
			return this.say('Usage: /new @<agent> <group,group> [open]');
		}
		if (RESERVED_NAMES.has(name)) {
			return this.say(`"${name}" is reserved: pick another name.`);
		}
		if (agents.has(name)) {
			return this.say(`"${name}" already exists.`);
		}

		const knownGroups = grantableGroups(this.gate.caps);
		const wantedGroups = groupList.split(',').filter(Boolean);
		if (wantedGroups.length === 0) {
			return this.say(`Give ${name} at least one group: /new @${name} <group,group>. Groups: ${knownGroups.join(', ')}`);
		}
		const unknownGroups = wantedGroups.filter((group) => !knownGroups.includes(group));
		if (unknownGroups.length > 0) {
			return this.say(`No such group: ${unknownGroups.join(', ')}. Groups: ${knownGroups.join(', ')}`);
		}

		const containment = kind === 'open' ? OPEN : CONTAINED;
		const caps = agents.create(name, wantedGroups, undefined, containment).capabilities();
		const capNames = caps.map((cap) => cap.name);
		const changingCaps = caps.filter((cap) => cap.capability.effect !== 'none').map((cap) => cap.name);
		const externalCaps = caps.filter((cap) => cap.capability.external).map((cap) => cap.name);

		const lines = [
			`Created ${name} with ${caps.length} capabilities: ${capNames.join(', ')}.`,
			'It reads non-sensitive output freely, asks before reading sensitive output, and asks before any change.',
		];
		if (containment.kind === 'open') {
			lines.push(
				'A harness of your own drives it. That harness may have read anything, so every change asks, whatever you allow.',
				'What it reads here goes wherever its harness sends things: the rule about sending private data out only covers its programs, views and triggers.',
				this.harnesses.howToConnect(name),
			);
			return this.say(lines.join('\n'));
		}
		if (changingCaps.length > 0 && externalCaps.length > 0) {
			lines.push(
				`Note: it can both make changes (${changingCaps.join(', ')}) and read outside content (${externalCaps.join(', ')}). Outside content could try to steer it.`,
			);
		}
		return this.say(lines.join('\n'));
	}

	private listAgents() {
		const agents = this.agents.all();
		if (agents.length === 0) {
			return this.say('No agents yet. Try: /new @finance brave,finnhub');
		}
		const rows = agents.map((agent) => {
			const groups = agent.groups.join(',');
			const driven = agent.containment.kind === 'open' ? ' · open' : '';
			return `${`@${agent.name}`.padEnd(13)} ${groups.padEnd(20)} ${this.rulesText(agent)}${driven}`;
		});
		return this.say(rows.join('\n'));
	}

	private connect(agentName: string) {
		const agent = this.agents.get(agentName);
		if (!agent) {
			return this.say('Usage: /connect @<agent>');
		}
		if (agent.containment.kind !== 'open') {
			return this.say(`${agentName} is driven by the model here. Make one for a harness with: /new @<agent> <group,group> open`);
		}
		return this.say(this.harnesses.howToConnect(agentName));
	}

	private startFresh(agentName: string) {
		if (!this.agents.has(agentName)) {
			return this.say('Usage: /fresh @<agent>');
		}
		if (this.conversations.startFresh(agentName) === 'busy') {
			return this.say(`${agentName} is working: try again when it is done.`);
		}
		return this.say(`${agentName} starts fresh: it remembers nothing of the conversation so far.`);
	}

	/**
	 * "/allow @helper read sensitive", "/deny @helper read caps/secret/salary":
	 * the verb is the rule. With a capability it is that capability's rule for
	 * this agent; without, the agent's own.
	 */
	private setRule(rule: Rule, agentName: string, action: string | undefined, target: string | undefined) {
		const agent = this.agents.get(agentName);
		if (!agent || (action !== 'read' && action !== 'change' && action !== 'send')) {
			return this.say(RULE_USAGE);
		}
		if (action === 'send' && rule === 'allow') {
			return this.say(SEND_ASKS);
		}
		if (target !== undefined && target !== 'sensitive') {
			return this.setCapabilityRule(rule, agent, action, target);
		}
		if (target === 'sensitive' && action !== 'read') {
			return this.say(RULE_USAGE);
		}

		// Setting an agent's rule starts it over: what was set for single capabilities of that kind goes too.
		if (action === 'read') {
			agent.setPolicy(target === 'sensitive' ? { readSensitive: rule } : { read: rule });
		} else if (action === 'change') {
			if (rule === 'deny') {
				return this.say(`Changes can be allowed or asked about for an agent. To deny one, name it: /deny @${agentName} change caps/<group>/<name>`);
			}
			agent.setPolicy({ mutating: rule });
		} else {
			agent.setPolicy({ send: rule as 'ask' | 'deny' });
		}
		agent.rules.clear(action);
		if (action === 'read') {
			agent.declassifications.clear();
		}
		return this.say(`@${agentName}: ${this.rulesText(agent)}${this.heldText(agent)}`);
	}

	/** A rule for one capability or projection, which comes before the agent's own. */
	private setCapabilityRule(rule: Rule, agent: Agent, action: Action, target: string) {
		const subjectName = withoutCapsPrefix(target);
		const { cap: capName, projection: projectionName } = parseCapabilityRef(subjectName ?? '');
		const cap = this.gate.caps.get(capName);
		if (subjectName === undefined || !cap || (projectionName !== undefined && !(projectionName in cap.projections))) {
			return this.say(`No capability or projection "${target}". See: /ls caps`);
		}
		if (action !== 'read' && projectionName !== undefined) {
			return this.say(`A projection is only read: set "${action}" on its capability.`);
		}
		agent.rules.set(subjectName, action, rule);
		if (action === 'read' && rule !== 'allow') {
			// Otherwise what its own programs make of it would still be read unasked.
			agent.declassifications.forget(subjectName);
		}
		const now = agent.ruleFor(subjectName, action);
		const floor = rule === 'allow' && now !== 'allow' ? ` It still asks: ${target} asks before every run.` : '';
		return this.say(`@${agent.name}: ${rule} ${action} ${target}.${floor}`);
	}

	/** Removes every rule set for one capability, so the agent's own rules decide again. */
	private resetCapability(agentName: string, subjectName: string | undefined) {
		const agent = this.agents.get(agentName);
		if (!agent || subjectName === undefined) {
			return this.say('Usage: /reset @<agent> caps/<group>/<name>');
		}
		agent.rules.reset(subjectName);
		agent.declassifications.forget(subjectName);
		return this.say(`@${agentName}: ${CAPS_PREFIX}${subjectName} follows its own rules again.`);
	}

	/** An agent's rules as the commands that would set them, then those set for single capabilities. */
	private rulesText(agent: Agent): string {
		const { read, readSensitive, mutating, send } = agent.policy;
		const own = [`${read} read`, `${readSensitive} read sensitive`, `${mutating} change`, `${send} send`];
		const single = agent.rules.list().map(({ subject, action, rule }) => `${rule} ${action} ${CAPS_PREFIX}${subject}`);
		const throughPrograms = agent.declassifications.list().map(({ source, program }) => `allow read ${CAPS_PREFIX}${declassifierRefText(source, program)}`);
		return [...own, ...single, ...new Set(throughPrograms)].join(', ');
	}

	/** What an agent's conversation has already read, which a tighter rule doesn't take back. */
	private heldText(agent: Agent): string {
		const read = agent.conversation.holds.sources;
		if (read.length === 0) {
			return '';
		}
		const sources = [...read].sort().map(sourceText);
		if (agent.containment.kind === 'open') {
			return `. It holds what it read from ${sources.join(', ')}: /fresh @${agent.name} forgets all but its harness.`;
		}
		return `. Its conversation still holds what it read from ${sources.join(', ')}: /fresh @${agent.name} starts it over.`;
	}

	private async list(target: string | undefined) {
		const path = target?.replace(/\/+$/, '');
		if (path === undefined || path === '') {
			const agents = this.agents.names().map((agentName) => `@${agentName}`);
			return this.say([CAPS_PREFIX, ...agents].join('\n'));
		}
		if (path === 'caps') {
			return this.say(this.groups().map((group) => `${CAPS_PREFIX}${group}`).join('\n'));
		}
		const group = withoutCapsPrefix(path);
		if (group !== undefined) {
			return this.listGroup(path, group);
		}
		const agentName = agentNamed(path);
		const agent = agentName === undefined ? undefined : this.agents.get(agentName);
		if (agent) {
			const programs = (await agent.programs.list()).map((name) => `@${agentName}/${name}`);
			return this.say(programs.join('\n') || '(no programs yet)');
		}
		return this.say(`/ls: ${target}: not found. Try: /ls caps, /ls caps/<group>, /ls @<agent>`);
	}

	private listGroup(path: string, group: string) {
		const caps = [...this.gate.caps.values()].filter((cap) => cap.group === group);
		if (caps.length === 0) {
			return this.say(`/ls: ${path}: no such group. See: /ls caps`);
		}
		const rows = caps.map((cap) => {
			const { effect, sensitive, description } = cap.capability;
			const type = KIND[cap.gives];
			const shortName = cap.name.split('/')[1]!;
			const effectColumn = effect === 'none' ? '' : effect;
			const sensitiveColumn = sensitive ? 'sensitive' : '';
			return `${shortName.padEnd(12)} ${type.padEnd(8)} ${effectColumn.padEnd(10)} ${sensitiveColumn.padEnd(10)} ${description}`;
		});
		return this.say(rows.join('\n'));
	}

	private async show(path: string) {
		const notFound = `/cat: ${path || '(nothing)'}: not found. Try: /cat caps/<group>/<name>, /cat @<agent>/<program>`;
		const capMatch = path.match(/^caps\/([\w-]+\/[\w-]+?)(\.ts)?$/);
		if (capMatch) {
			return this.say(this.describeCap(capMatch[1]!) ?? notFound);
		}
		const programMatch = path.match(/^@([\w-]+)\/([\w-]+?)(\.ts)?$/);
		if (programMatch) {
			const source = await this.agents.get(programMatch[1]!)?.programs.read(programMatch[2]!);
			return this.say(source ?? notFound);
		}
		return this.say(notFound);
	}

	private async runAsUser(target: string, jsonWords: string[]) {
		const [ownerWord, name = ''] = target.replace(/\.ts$/, '').split('/');
		const owner = this.agents.get(agentNamed(ownerWord) ?? '');
		if (!owner || !PROGRAM_NAME.test(name)) {
			return this.say('Usage: /run @<agent>/<program> [json input]');
		}
		let input: unknown;
		try {
			if (jsonWords.length > 0) {
				input = JSON.parse(jsonWords.join(' '));
			}
		} catch {
			return this.say('The input is not valid JSON.');
		}

		const run = await collect(this.gate, { who: USER, owner, name, input });
		// The user sees the error whatever it carries.
		if (run.ending.kind === 'failed') {
			return this.say(`/run: ${errorMessage(run.ending.error)}`);
		}
		if (run.ending.kind === 'timed-out' && run.values.length === 0) {
			return this.say(`/run: @${owner.name}/${name} gave nothing within 4 s.`);
		}
		if (run.gives === 'none') {
			return this.say(`/run: ${target} is done. It gives nothing.`);
		}
		const output = run.values.length === 1 ? run.values[0] : run.values;
		return this.terminal.json(`@${owner.name}/${name}`, output);
	}

	private listViews() {
		const rows = [...this.terminal.live.values()].map((view) => `${view.id.padEnd(5)} ${view.who.padEnd(12)} ${view.title}`);
		return this.say(rows.join('\n') || 'Nothing is running.');
	}

	private listTriggers() {
		const rows = this.triggers.list().map((each) => {
			const counts = [`${each.runs} run${each.runs === 1 ? '' : 's'}`];
			if (each.running) {
				counts.push('one going');
			}
			if (each.waiting > 0) {
				counts.push(`${each.waiting} waiting`);
			}
			if (each.skipped > 0) {
				counts.push(`${each.skipped} skipped`);
			}
			const row = `${each.id.padEnd(5)} ${each.agent.padEnd(12)} ${targetLabel(each.trigger)} → ${targetLabel(each.program)}  (${counts.join(', ')})`;
			return [row, ...each.allowed.map((allowed) => `      may, without asking: ${allowed}`)].join('\n');
		});
		return this.say(rows.join('\n') || 'Nothing is attached.');
	}

	private detach(id: string) {
		if (!this.triggers.detach(id)) {
			return this.say(`/detach: nothing is attached as ${id || '(none given)'}. See: /triggers`);
		}
		return this.say(`Detached ${id}.`);
	}

	private stopView(id: string) {
		const view = this.terminal.live.get(id);
		if (!view) {
			// A view whose values have ended can still be calling.
			if (this.terminal.stopCalls(id)) {
				return this.say(`Stopped ${id}.`);
			}
			return this.say(`/stop: no view ${id || '(none given)'}. See: /views`);
		}
		view.stop();
		return this.say(`Stopped ${view.id}.`);
	}

	/** For `/cat caps/...`: the capability's flags and schema, as an agent sees it. */
	private describeCap(name: string): string | undefined {
		const cap = this.gate.caps.get(name);
		if (!cap) {
			return undefined;
		}
		const { effect, sensitive, external, description } = cap.capability;
		const type = KIND[cap.gives];
		const sensitivity = sensitive ? 'sensitive' : 'not sensitive';
		const reach = external ? 'external' : 'local';
		const schemas = cap.schemaSource || 'It takes no input and gives nothing.';
		return `${description}\n${type} · effect ${effect} · ${sensitivity} · ${reach}\n\n${schemas}`;
	}
}
