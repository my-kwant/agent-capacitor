import { take, type Subscription } from 'rxjs';
import type { Agent } from './agents.ts';
import { Deadline } from './deadline.ts';
import type { Gives } from './define.ts';
import type { Gate, GateUi, RunTarget } from './gate.ts';
import { importSpecifiers } from './imports.ts';
import { strictest, type Rule } from './policy.ts';
import type { Shape } from './sandbox/quickjs.ts';
import { capabilityRefText, parseTarget, targetLabel } from './target.ts';
import { newTaint, type Held, type Taint } from './taint.ts';

// Sinks: what opens an invokable and turns its values into what a reader
// receives. They are functions over the gate, which runs and checks every
// call, and an agent, which says what it may read.
//
//   - `collect` gathers a run's values for a caller allowed to see them all:
//     the user's /run, and `deliver`.
//   - `deliver` is the agent sink: it decides what an agent's conversation
//     receives from a run, and records what the conversation now holds.
//     run_program words its result; a trigger's wake would call it too.
//   - A view is the third sink. It is in the surface, since its reader is
//     the user's screen: it subscribes to an invokable's values itself.

/**
 * A run's time limit, or two: `one`, how long to wait for a value, and
 * `many`, how long to keep sampling a run that gives many once its first
 * value has arrived.
 */
export type Limit = number | { one: number; many: number };

export type CollectRequest = RunTarget & {
	/** Stop after this many values. */
	maxValues?: number;
	limit?: Limit;
};

/** What to run for an agent, and how much of it to wait for. */
export type DeliverRequest = {
	/** A program in the agent's own home, or "caps/<group>/<name>". */
	name: string;
	input?: unknown;
	maxValues?: number;
	limit?: Limit;
};

/**
 * What an agent's conversation received from a run.
 *
 * `withheld` is the one result for any run that read data the agent may not
 * read, however it ended, built only from what was known before it ran: the
 * schemas it declares and the projections of what it imports. Otherwise a
 * program could signal a secret through how it ends, one bit per run.
 */
export type Delivery =
	/** Its values: one, or a list. `cutShortAfterMs`: its time ran out, and these are the values so far. */
	| { kind: 'output'; output: unknown; cutShortAfterMs?: number }
	/** It gives nothing, and it finished. */
	| { kind: 'done' }
	/** It failed, and the agent may read why. */
	| { kind: 'failed'; error: unknown }
	/** Its time ran out before any value arrived. */
	| { kind: 'nothing-arrived'; afterMs: number }
	| { kind: 'withheld'; schema: string | undefined; instead: string[] };

function errorText(error: unknown): string {
	if (error instanceof Error) {
		return error.message;
	}
	return String(error);
}

/** How a collected run ended. */
export type Ending =
	/** It gave every value it had, or as many as were asked for. */
	| { kind: 'complete' }
	/** Its time limit passed. `values` holds what it gave before then. */
	| { kind: 'timed-out' }
	/** It threw. Never rethrown, so the caller can decide who may see the error. */
	| { kind: 'failed'; error: unknown };

export type CollectResult = {
	values: unknown[];
	/**
	 * What it turned out to give. "none": it gives nothing, so `values` is
	 * empty by design. A stream that ended empty is still "many".
	 */
	gives: Gives;
	taint: Taint;
	ending: Ending;
	/** The schemas the run declares, as zod source, once it has started. */
	schema: string | undefined;
	/** The time limit it ran under, in milliseconds. */
	limit: number;
};

/** Until a run says what it gives, it gets the limit for one value. */
function startingLimitMs(limit: Limit): number {
	if (typeof limit === 'number') {
		return limit;
	}
	return limit.one;
}

/**
 * How long a run that gives many values is sampled once its first value has
 * arrived. Until then it waits as long as for one value: a pipeline that
 * reduces a stream (take 5, then average) gives its one value late.
 */
function samplingMs(limit: Limit): number {
	if (typeof limit === 'number') {
		return limit;
	}
	return limit.many;
}


/**
 * Projections `agent` may read of the capabilities a program imports, as
 * import lines ready to copy: for a withheld run, so the agent knows what
 * it could read instead. Read from the program's source and the programs
 * it imports, never from what a run touched, so it is the same however
 * the run went.
 */
export async function readableInstead(agent: Agent, name: string): Promise<string[]> {
	const reachable = new Map(agent.capabilities().map((cap) => [cap.name, cap]));
	const imported = new Set<string>();
	const target = parseTarget(name);
	if (target.kind === 'capability') {
		imported.add(target.cap);
	} else {
		await collectImports(agent, target.name, imported, new Set());
	}

	const lines: string[] = [];
	for (const capName of [...imported].sort()) {
		const cap = reachable.get(capName);
		if (!cap) {
			continue;
		}
		const readsOf = (subjectName: string) => agent.ruleFor(subjectName, 'read');
		const projectionSubjects = Object.keys(cap.projections).map((projection) => ({ projection, subjectName: capabilityRefText({ cap: capName, projection }) }));
		const readable = projectionSubjects.filter(({ subjectName }) => readsOf(subjectName) === 'allow').map(({ projection }) => projection);
		const hidesSomething = [capName, ...projectionSubjects.map(({ subjectName }) => subjectName)].some((subjectName) => readsOf(subjectName) !== 'allow');
		if (readable.length > 0 && hidesSomething) {
			lines.push(`import { ${readable.join(', ')} } from 'caps/${capName}';`);
		}
	}
	return lines;
}

/** The capabilities a program imports, following the programs it imports in the same home. */
async function collectImports(owner: Agent, name: string, imported: Set<string>, visited: Set<string>) {
	if (visited.has(name)) {
		return;
	}
	visited.add(name);
	const source = (await owner.programs.read(name)) ?? '';
	for (const specifier of importSpecifiers(source)) {
		const capability = /^caps\/([\w-]+\/[\w-]+)/.exec(specifier);
		if (capability) {
			imported.add(capability[1]!);
			continue;
		}
		const program = /^\.\/([a-z][a-z0-9-]*)(\.ts|\.js)?$/.exec(specifier);
		if (program) {
			await collectImports(owner, program[1]!, imported, visited);
		}
	}
}

/**
 * Whether `agent` may read what `taint` describes without being asked: every
 * source it read allows it. A run that read nothing is readable.
 */
export function readable(agent: Agent, taint: Held): boolean {
	return readRule(agent, taint) === 'allow';
}

/**
 * Whether `agent` may read output derived from `taint`: the strictest rule
 * across its sources. Decides and touches nothing: showing the output and
 * asking the user are `mayRead`'s.
 */
export function readRule(agent: Agent, taint: Held): Rule {
	return strictest(agent.readRules(taint).map(({ rule }) => rule));
}

/**
 * Delivers an output to an agent's conversation, as the read rule allows:
 * shows it to the user either way, asks about the sources whose rule says
 * to ask, and records what the conversation now holds. One method, so a
 * sink can't hand an agent output without the record that it has it.
 */
export async function mayRead(ui: GateUi, agent: Agent, value: unknown, taint: Held, title: string): Promise<boolean> {
	const rule = readRule(agent, taint);
	const rules = agent.readRules(taint);
	if (rule === 'deny') {
		ui.show(title, value);
		return false;
	}
	if (rule === 'allow') {
		ui.show(title, value, agent.name);
		agent.conversation.absorb(taint);
		return true;
	}
	ui.show(title, value);

	const asking = rules.filter(({ rule }) => rule === 'ask').map(({ source }) => source);
	const asksAboutPrivateData = taint.labels.has('sensitive');
	const what = asksAboutPrivateData ? 'private data' : 'this';
	const sources = asking.join(', ');
	// What is already allowed is named too: the question is about the output, which mixes them.
	const allowed = rules.filter(({ rule }) => rule === 'allow').map(({ source }) => source);
	const mixedWith = allowed.length > 0 ? `, mixed with ${allowed.join(', ')}, which it may already read` : '';
	// The model is a sink too: what the agent reads goes to it.
	const offMachine = asksAboutPrivateData && agent.model === 'external' ? ' Its model runs off this machine, so reading it sends it there.' : '';
	const answer = await ui.ask({
		text: `${agent.name} wants to read ${what} from ${sources}${mixedWith}.${offMachine}`,
		choices: [
			{ id: 'once', label: 'once' },
			// Covers these capabilities only: a grant for one never reaches another.
			{ id: 'always', label: `always, from ${sources}` },
			{ id: 'no', label: 'no' },
		],
		// Reading is not a change: a spoken answer may settle it.
		voice: true,
	});

	if (answer === 'always') {
		for (const source of asking) {
			agent.rules.set(source, 'read', 'allow');
		}
		const undo = asking.map((source) => `/reset @${agent.name} caps/${source}`).join('; ');
		ui.say(`${agent.name} may now read from ${sources} without asking. Undo with: ${undo}`);
	}
	if (answer === 'no') {
		return false;
	}
	agent.conversation.absorb(taint);
	return true;
}

/**
 * Runs something for an agent and delivers the result to its conversation,
 * as far as the read rule allows. Whatever is driving the conversation (a
 * tool call today, a trigger's wake later) gets a Delivery and words it.
 *
 * The flow:
 *   1. Collect the run. The user sees how it really ended either way.
 *   2. If the agent may not read what it touched, the result is `withheld`,
 *      the same for every ending, and its conversation absorbs nothing.
 *   3. Otherwise the ending decides: an error, nothing in time, done, or
 *      output. Output asks the user first where the rule says to, and a
 *      "no" is `withheld` too.
 *   4. Anything the agent received is absorbed: an error and "done" carry
 *      what the run held, as output does.
 *
 * What still differs between withheld runs is timing: how long one takes,
 * and whether the user was asked first.
 */
export async function deliver(gate: Gate, agent: Agent, request: DeliverRequest): Promise<Delivery> {
	const { ui } = gate;
	const { name } = request;
	const title = targetLabel(name);
	const invokable = gate.resolve(agent, agent, name);
	const run = await collect(gate, { who: agent, owner: agent, ...request });
	const { ending } = run;
	const mayReadIt = readable(agent, run.taint);
	// From what was known before it ran, so two withheld runs can't differ by how far they got.
	const withheld = async (): Promise<Delivery> => {
		const schema = invokable.shape ? invokable.shape.schema : run.schema;
		return { kind: 'withheld', schema, instead: await readableInstead(agent, name) };
	};

	if (ending.kind === 'failed') {
		if (mayReadIt) {
			agent.conversation.absorb(run.taint);
			return { kind: 'failed', error: ending.error };
		}
		ui.log(agent.name, `${title} failed`, errorText(ending.error));
		return withheld();
	}
	if (ending.kind === 'timed-out' && run.values.length === 0) {
		if (mayReadIt) {
			return { kind: 'nothing-arrived', afterMs: run.limit };
		}
		ui.log(agent.name, `${title} gave nothing within ${run.limit / 1000} s`);
		return withheld();
	}
	if (run.gives === 'none') {
		// Nothing to read, but that it finished is derived from whatever it read on the way.
		if (!mayReadIt) {
			return withheld();
		}
		agent.conversation.absorb(run.taint);
		return { kind: 'done' };
	}

	const output = run.values.length === 1 ? run.values[0] : run.values;
	if (!(await mayRead(ui, agent, output, run.taint, title))) {
		return withheld();
	}
	if (ending.kind === 'timed-out') {
		return { kind: 'output', output, cutShortAfterMs: run.limit };
	}
	return { kind: 'output', output };
}

/**
 * Runs a program or capability until it has given `maxValues` values or
 * its time limit has passed, and says how it ended. Never throws.
 *
 * The flow:
 *   1. It subscribes to the run's values, at most `maxValues` of them.
 *   2. A Deadline starts with the limit for one value. Once the run has
 *      started and said it gives many, its first value switches it to the
 *      limit for many. Every wait on the user pauses it (`hold`).
 *   3. Whichever comes first ends it: the values complete, the run fails,
 *      or the deadline passes. Ending unsubscribes, which aborts the run
 *      without waiting for it, so a capability that ignores its signal
 *      can't hold the turn past the limit.
 */
export function collect(gate: Gate, request: CollectRequest): Promise<CollectResult> {
	const { maxValues = 10, limit = 4000 } = request;
	const taint = newTaint();
	const values: unknown[] = [];
	let shape: Shape | undefined;

	return new Promise((resolve) => {
		let reading: Subscription | undefined;
		let ended = false;
		const end = (ending: Ending) => {
			if (ended) {
				return;
			}
			ended = true;
			deadline.stop();
			reading?.unsubscribe();
			resolve({ values, gives: givesOf(shape, values, ending), taint, ending, schema: shape?.schema, limit: deadline.limitMs });
		};
		const deadline = new Deadline(startingLimitMs(limit), () => end({ kind: 'timed-out' }));

		const opened = gate.resolve(request.who, request.owner, request.name).open(request.input, {
			taint,
			hold: (waiting) => deadline.pauseWhile(waiting),
		});
		void opened.started.then((startedShape) => {
			shape = startedShape;
		});

		deadline.start();
		reading = opened.values.pipe(take(maxValues)).subscribe({
			next: (value) => {
				values.push(value);
				if (values.length === 1 && shape?.gives === 'many') {
					deadline.leave(samplingMs(limit));
				}
			},
			error: (error: unknown) => end({ kind: 'failed', error }),
			complete: () => end({ kind: 'complete' }),
		});
		// It may have ended while subscribing, before there was anything to unsubscribe.
		if (ended) {
			reading.unsubscribe();
		}
	});
}

/**
 * What a collected run turned out to give. A capability says before it runs.
 * A program says "many" when it starts; otherwise it gave none if it ended
 * well without a value, and one if not.
 */
function givesOf(shape: Shape | undefined, values: unknown[], ending: Ending): Gives {
	if (shape?.gives === 'many' || shape?.gives === 'none') {
		return shape.gives;
	}
	if (values.length === 0 && ending.kind === 'complete') {
		return 'none';
	}
	return 'one';
}
