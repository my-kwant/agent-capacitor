import { converse, route, type Message, type Model } from '@ajit/agents';
import type { Agent, Runtime } from '@ajit/core';
import type { Terminal } from './terminal.ts';

// Who a message goes to, and in what order.
//
// How it is organized:
//   - Each agent has a `Line`: either idle, or busy with some messages queued
//     and a promise for the last of them. A message for a busy agent waits
//     behind the others, so each agent works through its messages in order,
//     while different agents work at once.
//   - The pure functions `accepted` and `finishedOne` are the only ways a line
//     changes. `send` applies the first when a message arrives; the message's
//     own `finally` applies the second when it is done.
//   - Messages without "@" go through `route`, one at a time, so each sees
//     which agent answered the one before it.

type Line =
	| { kind: 'idle' }
	/** `queued` counts every accepted message not yet finished, including the one running. */
	| { kind: 'busy'; queued: number; last: Promise<void> };


const IDLE: Line = { kind: 'idle' };

/** How many messages are ahead of a new one. */
function messagesAhead(line: Line): number {
	if (line.kind === 'idle') {
		return 0;
	}
	return line.queued;
}

/** The promise a new message waits on before it starts. */
function waitFor(line: Line): Promise<void> {
	if (line.kind === 'idle') {
		return Promise.resolve();
	}
	return line.last;
}

/** A new message joins the line; `last` is the promise for it. */
function accepted(line: Line, last: Promise<void>): Line {
	return { kind: 'busy', queued: messagesAhead(line) + 1, last };
}

/** One message is done. The line is idle once none are left. */
function finishedOne(line: Line): Line {
	if (line.kind === 'idle' || line.queued <= 1) {
		return IDLE;
	}
	return { ...line, queued: line.queued - 1 };
}

function errorMessage(err: unknown): string {
	if (err instanceof Error) {
		return err.message;
	}
	return String(err);
}

export class Conversations {
	/** Each agent's line of waiting messages. What it has said and heard is in the store. */
	private readonly lines = new Map<string, Line>();
	/** The agent that answered last, for follow-ups. */
	private lastAgent: string | undefined;
	/** The routing of the message before, which the next one waits for. */
	private routing = Promise.resolve();

	constructor(
		private readonly runtime: Runtime,
		private readonly terminal: Terminal,
		private readonly model: Model,
	) { }

	private say(text: string) {
		this.terminal.say('system', text);
	}

	private get histories() {
		return this.runtime.store.conversations;
	}

	private lineOf(name: string): Line {
		return this.lines.get(name) ?? IDLE;
	}

	/** One turn: the agent answers `text`, and the history it grew is stored again. */
	private async turn(agent: Agent, text: string) {
		const history = (this.histories.get(agent.name) as Message[] | undefined) ?? [{ role: 'system', content: '' }];
		try {
			await converse(this.runtime, this.terminal, this.model, agent, history, text);
		} finally {
			this.histories.set(agent.name, history);
		}
	}

	/** Queues a message for one agent. It starts once the messages ahead of it are done. */
	send(name: string, text: string) {
		const agent = this.runtime.agents.get(name)!;
		const line = this.lineOf(name);
		this.lastAgent = name;

		const ahead = messagesAhead(line);
		if (ahead > 0) {
			const aheadText = ahead === 1 ? 'one message' : `${ahead} messages`;
			this.say(`${name} is busy; this is queued behind ${aheadText}.`);
		}

		const done = waitFor(line)
			.then(() => this.turn(agent, text))
			.catch((err) => {
				this.say(`${name} failed: ${errorMessage(err)}`);
			})
			.finally(() => {
				this.lines.set(name, finishedOne(this.lineOf(name)));
			});
		this.lines.set(name, accepted(line, done));
	}

	/**
	 * Starts an agent's conversation over: its history goes, and with it what
	 * the runtime knew it held, so private data or outside text it read no
	 * longer makes its calls ask. Refused while it is working.
	 */
	startFresh(name: string): 'started' | 'busy' {
		if (this.lineOf(name).kind === 'busy') {
			return 'busy';
		}
		this.histories.delete(name);
		if (this.lastAgent === name) {
			this.lastAgent = undefined;
		}
		this.runtime.startFresh(name);
		return 'started';
	}

	/**
	 * Resolves once every routed and queued message is done, including any
	 * that arrive while waiting. For scripts and tests: the app itself never
	 * waits for agents.
	 */
	async idle(): Promise<void> {
		for (; ;) {
			await this.routing;
			const pending: Promise<void>[] = [];
			for (const line of this.lines.values()) {
				if (line.kind === 'busy') {
					pending.push(line.last);
				}
			}
			if (pending.length === 0) {
				return;
			}
			await Promise.all(pending);
		}
	}

	/** Sends a message without "@" to whichever agent fits, after the messages routed before it. */
	route(text: string): Promise<void> {
		this.routing = this.routing.then(() => this.routeOne(text));
		return this.routing;
	}

	private async routeOne(text: string) {
		const { runtime } = this;
		if (runtime.agents.size === 0) {
			return this.say('No agents yet. Make one first, e.g.: /new @finance brave,finnhub');
		}
		let picked;
		try {
			picked = await route(runtime, this.model, text, this.lastAgent);
		} catch (err) {
			return this.say(`Routing failed: ${errorMessage(err)}. Address an agent with @<name>.`);
		}
		if ('none' in picked) {
			const groups = [...new Set([...runtime.caps.values()].map((cap) => cap.group))];
			const agents = [...runtime.agents.keys()];
			return this.say(`No agent fits this (${picked.reason}). Agents: ${agents.join(', ')}. Groups you could give one: ${groups.join(', ')}.`);
		}
		this.say(`→ ${picked.agent}`);
		this.send(picked.agent, text);
	}
}
