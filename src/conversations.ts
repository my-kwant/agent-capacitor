import { converse, route, type Message, type Model } from '@ajit/agents';
import type { Runtime } from '@ajit/core';
import type { Terminal } from './terminal.ts';

// Who a message goes to, and in what order. Each agent works through its
// messages in order; different agents work at once.

export class Conversations {
  private readonly histories = new Map<string, Message[]>();
  private readonly queues = new Map<string, Promise<void>>();
  private readonly waiting = new Map<string, number>();
  /** The agent that answered last, for follow-ups. */
  private last: string | undefined;
  private routing = Promise.resolve();

  constructor(
    private readonly runtime: Runtime,
    private readonly terminal: Terminal,
    private readonly model: Model,
  ) {}

  private say(text: string) {
    this.terminal.say('system', text);
  }

  /** Queues a message for one agent. */
  send(name: string, text: string) {
    const agent = this.runtime.agents.get(name)!;
    this.last = name;
    if (!this.histories.has(name)) this.histories.set(name, [{ role: 'system', content: '' }]);
    const ahead = this.waiting.get(name) ?? 0;
    if (ahead) this.say(`${name} is busy; this is queued behind ${ahead === 1 ? 'one message' : `${ahead} messages`}.`);
    this.waiting.set(name, ahead + 1);
    const next = (this.queues.get(name) ?? Promise.resolve())
      .then(() => converse(this.runtime, this.terminal, this.model, agent, this.histories.get(name)!, text))
      .catch((err) => this.say(`${name} failed: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => this.waiting.set(name, (this.waiting.get(name) ?? 1) - 1));
    this.queues.set(name, next);
  }

  /** Sends a message without "@" to whichever agent fits. Messages are routed in the order they came, so a follow-up sees who answered the one before it. */
  route(text: string): Promise<void> {
    this.routing = this.routing.then(() => this.routeOne(text));
    return this.routing;
  }

  private async routeOne(text: string) {
    const { runtime } = this;
    if (!runtime.agents.size) return this.say('No agents yet. Make one first, e.g.: create agent finance brave,finnapi');
    let picked;
    try {
      picked = await route(runtime, this.model, text, this.last);
    } catch (err) {
      return this.say(`Routing failed: ${err instanceof Error ? err.message : String(err)}. Address an agent with @<name>.`);
    }
    if ('none' in picked) {
      const groups = [...new Set([...runtime.caps.values()].map((c) => c.group))].join(', ');
      return this.say(`No agent fits this (${picked.reason}). Agents: ${[...runtime.agents.keys()].join(', ')}. Groups you could give one: ${groups}.`);
    }
    this.say(`→ ${picked.agent}`);
    this.send(picked.agent, text);
  }
}
