import { converse, route, type Model } from '@ajit/agents';
import { grantableGroups } from '@ajit/core';
import type { Runtime } from '@ajit/runtime';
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
	/** Each agent's line of waiting messages. What it has said and heard is the agent's own. */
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

	private lineOf(name: string): Line {
		return this.lines.get(name) ?? IDLE;
	}

	/** Queues a message for one agent. It starts once the messages ahead of it are done. An open agent has no model here to hear it. */
	send(name: string, text: string) {
		const operations = this.runtime.agent(name)!;
		if (operations.agent.containment.kind === 'open') {
			return this.say(`${name} is driven by a harness of its own: talk to it there.`);
		}
		const line = this.lineOf(name);
		this.lastAgent = name;

		const ahead = messagesAhead(line);
		if (ahead > 0) {
			const aheadText = ahead === 1 ? 'one message' : `${ahead} messages`;
			this.say(`${name} is busy; this is queued behind ${aheadText}.`);
		}

		const done = waitFor(line)
			.then(() => converse(operations, this.terminal, this.model, text))
			.catch((err) => {
				this.say(`${name} failed: ${errorMessage(err)}`);
			})
			.finally(() => {
				this.lines.set(name, finishedOne(this.lineOf(name)));
			});
		this.lines.set(name, accepted(line, done));
	}

	/**
	 * Starts an agent's conversation over, so private data or outside text it
	 * read no longer makes its calls ask. Refused while it is working.
	 */
	startFresh(name: string): 'started' | 'busy' {
		if (this.lineOf(name).kind === 'busy') {
			return 'busy';
		}
		if (this.lastAgent === name) {
			this.lastAgent = undefined;
		}
		this.runtime.agents.get(name)?.conversation.startFresh();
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
		const { gate, agents } = this.runtime;
		// An open agent is talked to in its own harness.
		const here = agents.all().filter((agent) => agent.containment.kind === 'contained');
		if (here.length === 0) {
			return this.say('No agent here to pick this up. Make one first, e.g.: /new @finance brave,finnhub');
		}
		let picked;
		try {
			picked = await route(here, this.model, text, this.lastAgent);
		} catch (err) {
			return this.say(`Routing failed: ${errorMessage(err)}. Address an agent with @<name>.`);
		}
		if ('none' in picked) {
			return this.say(`No agent fits this (${picked.reason}). Agents: ${here.map((agent) => agent.name).join(', ')}. Groups you could give one: ${grantableGroups(gate.caps).join(', ')}.`);
		}
		this.say(`→ ${picked.agent}`);
		this.send(picked.agent, text);
	}
}
