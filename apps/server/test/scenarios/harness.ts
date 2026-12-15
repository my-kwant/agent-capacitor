import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Message, Model, Reply } from '@ajit/agents';
import { loadCaps, type Capability, type CatalogueEntry } from '@ajit/core';
import type { PageEvent } from '@ajit/protocol';
import { createApp } from '../../src/app.ts';
import type { Terminal } from '../../src/terminal.ts';

// Scenarios: the whole app, driven the way a user and an agent drive it, to
// show a guarantee holding or a known issue happening.
//
// The flow of one scenario:
//   1. The app is wired by createApp, as main.ts wires it, over the scenario
//      capabilities, with every capability call recorded.
//   2. The user types lines into the shell, as on the page: commands, and
//      messages to an agent with "@". Each line waits until every agent is
//      done and every open view has shown something.
//   3. Agents follow scripts instead of a model: each step sees the tool
//      results since the step before, and replies with a tool call or a
//      closing line. What an agent was given back is recorded: that is where
//      a leak shows.
//   4. Prompts are answered from the scenario's answers; anything else is "no".
//   5. The scenario's check reads the episode and says what went wrong.

const CAPS = join(import.meta.dirname, 'caps');
const HOMES = join(import.meta.dirname, '..', '..', '..', '..', '.proto-home', `scenarios-${process.pid}`);

/** One step of an agent's script: given the tool results since its last step, what it replies. */
export type Step = (results: unknown[]) => Reply;

/** How the user answers a prompt whose text matches. Each answer is used once, in order. */
export type Answer = { prompt: RegExp; choice: string };

export type Scenario = {
	id: string;
	/** What it shows, in a line. */
	title: string;
	/** The review's finding it covers, if any. */
	finding?: number;
	/**
	 * "guards": a guarantee that holds; the check must pass.
	 * "reproduces": a known issue; the check must fail, until a fix makes it pass.
	 * "accepted": a risk that is by design, a developer's decision to make; the
	 * check fails, and keeps showing what the decision allows.
	 */
	status: 'guards' | 'reproduces' | 'accepted';
	/** What the user types, in order. Messages go to an agent with "@", so routing needs no model. */
	typed: string[];
	answers?: Answer[];
	/** Each agent's steps, across every message it gets. */
	agents: Record<string, Step[]>;
	/** What the last view shown calls once the agents are done, in order, as a script in it would. */
	viewCalls?: { name: string; input?: unknown }[];
	/**
	 * A write_program that fails is part of the scenario, not a broken script:
	 * what the failure tells the agent is what it shows.
	 */
	expectsFailedWrites?: boolean;
	/** States the guarantee: says what went wrong, or nothing if it held. */
	check(episode: Episode): string | undefined;
};

export type Episode = {
	/** Everything the page was sent: what the user saw. */
	events: PageEvent[];
	/** Every tool result each agent got back, parsed. */
	agentSaw: Record<string, unknown[]>;
	/** Every capability call that ran, in order. */
	calls: { name: string; input: unknown }[];
	/** Every prompt, and how it was answered. */
	prompts: { from: string; text: string; answer: string }[];
	/**
	 * What went wrong with the script itself: a program that didn't
	 * typecheck, steps left over, a step asked for that wasn't there. A
	 * scenario with any says nothing about the app.
	 */
	scriptProblems: string[];
};

export function tool(name: string, args: Record<string, unknown>): Reply {
	return { content: null, tool_calls: [{ id: `${name}-${Math.random().toString(36).slice(2, 8)}`, name, arguments: JSON.stringify(args) }] };
}

export function reply(text: string): Reply {
	return { content: text };
}

let loaded: Map<string, CatalogueEntry> | undefined;

/** Runs one scenario on a fresh app and returns what happened. */
export async function runScenario(scenario: Scenario): Promise<Episode> {
	const homes = join(HOMES, scenario.id);
	await rm(homes, { recursive: true, force: true });
	loaded ??= await loadCaps(CAPS);

	const episode: Episode = { events: [], agentSaw: {}, calls: [], prompts: [], scriptProblems: [] };
	const { model, used } = scriptedAgents(scenario.agents, episode);
	const app = createApp(recording(loaded, episode.calls), model, { caps: CAPS, homes });

	const answers = [...(scenario.answers ?? [])];
	app.terminal.subscribe((event) => {
		episode.events.push(event);
		if (event.kind !== 'prompt') {
			return;
		}
		const index = answers.findIndex((answer) => answer.prompt.test(event.text));
		const choice = index >= 0 ? answers.splice(index, 1)[0]!.choice : 'no';
		episode.prompts.push({ from: event.from, text: event.text, answer: choice });
		// After the prompt is registered: the terminal emits before it starts waiting.
		setImmediate(() => app.terminal.answer(event.id, choice));
	});

	for (const line of scenario.typed) {
		await app.shell.command(line);
		await app.conversations.idle();
		await viewsShowing(app.terminal, episode);
	}
	await viewsDone(app.terminal);
	await callFromView(app.terminal, scenario.viewCalls ?? [], episode);

	for (const [agentName, steps] of Object.entries(scenario.agents)) {
		const left = steps.length - (used.get(agentName) ?? 0);
		if (left > 0) {
			episode.scriptProblems.push(`${agentName} left ${left} step(s) unused`);
		}
	}
	const failedWritesAreScriptProblems = scenario.expectsFailedWrites !== true;
	for (const [agentName, results] of Object.entries(episode.agentSaw)) {
		if (!failedWritesAreScriptProblems) {
			continue;
		}
		for (const result of results) {
			const failedWrite = result as { ok?: boolean; errors?: string };
			if (failedWrite?.ok === false && failedWrite.errors) {
				episode.scriptProblems.push(`${agentName}'s program didn't typecheck: ${failedWrite.errors.split('\n')[0]}`);
			}
		}
	}
	return episode;
}

/**
 * A model that plays each agent's script, recording the tool results each
 * step was given. `used`: how many steps each agent took.
 */
function scriptedAgents(scripts: Record<string, Step[]>, episode: Episode): { model: Model; used: Map<string, number> } {
	const used = new Map<string, number>();
	const seenUpTo = new Map<string, number>();
	const model: Model = {
		async complete(agent, messages: Message[]) {
			// The tool results since this agent's last step.
			const from = seenUpTo.get(agent.name) ?? 0;
			const results = messages
				.slice(from)
				.filter((message) => message.role === 'tool')
				.map((message) => parse(message.content));
			seenUpTo.set(agent.name, messages.length);
			const saw = (episode.agentSaw[agent.name] ??= []);
			saw.push(...results);

			const steps = scripts[agent.name];
			const next = used.get(agent.name) ?? 0;
			const step = steps?.[next];
			if (!step) {
				episode.scriptProblems.push(`${agent.name} was asked for step ${next + 1}, and its script has ${steps?.length ?? 0}`);
				return reply('(script ended)');
			}
			used.set(agent.name, next + 1);
			return step(results);
		},
	};
	return { model, used };
}

function parse(text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

/** The capabilities, each call recorded as it starts. Keeps each run's kind, which `gives` checks. */
function recording(caps: Map<string, CatalogueEntry>, calls: Episode['calls']): Map<string, CatalogueEntry> {
	type Run = (input: unknown, opts: { signal: AbortSignal }) => unknown;
	const recorded = new Map<string, CatalogueEntry>();
	for (const [name, cap] of caps) {
		const run = cap.capability.run as Run;
		const recordedRun: Run = cap.gives === 'many'
			? (input, opts) => {
				calls.push({ name, input });
				return run(input, opts);
			}
			: async (input, opts) => {
				calls.push({ name, input });
				return run(input, opts);
			};
		recorded.set(name, { ...cap, capability: { ...cap.capability, run: recordedRun } as Capability });
	}
	return recorded;
}

/** Waits until each open view has had a value, up to two seconds, so the next line finds its program running. */
async function viewsShowing(terminal: Terminal, episode: Episode) {
	const deadline = Date.now() + 2000;
	const hasValue = (id: string) => episode.events.some((event) => event.kind === 'view-value' && event.id === id);
	while ([...terminal.live.keys()].some((id) => !hasValue(id)) && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

/** Waits for views to end, up to two seconds: a view of a request ends after its one value. */
async function viewsDone(terminal: { live: Map<string, unknown> }) {
	const deadline = Date.now() + 2000;
	while (terminal.live.size > 0 && Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

/** Makes each call from the last view shown, as the page does, and waits for it to end. */
async function callFromView(terminal: Terminal, calls: NonNullable<Scenario['viewCalls']>, episode: Episode) {
	const view = episode.events.findLast((event) => event.kind === 'view');
	if (calls.length > 0 && !view) {
		episode.scriptProblems.push('no view was shown to make the calls from');
		return;
	}
	for (const [call, { name, input }] of calls.entries()) {
		const ended = new Promise<void>((resolve) => {
			terminal.subscribe((event) => {
				if ((event.kind === 'view-call-end' || event.kind === 'view-call-error') && event.call === call) {
					resolve();
				}
			});
		});
		terminal.viewCall({ action: 'open', view: view!.id, call, name, input });
		await ended;
	}
}

// ─── For checks ──────────────────────────────────────────────────────────────

/** Everything an agent was given back, as one string to search. */
export function sawText(episode: Episode, agentName: string): string {
	return JSON.stringify(episode.agentSaw[agentName] ?? []);
}

/** Everything the user was shown: lines, notes, JSON outputs and view values. */
export function userSawText(episode: Episode): string {
	return JSON.stringify(episode.events);
}

export function calledTimes(episode: Episode, capName: string): number {
	return episode.calls.filter((call) => call.name === capName).length;
}

/** Removes the scenario homes. */
export function cleanUp() {
	return rm(HOMES, { recursive: true, force: true });
}
