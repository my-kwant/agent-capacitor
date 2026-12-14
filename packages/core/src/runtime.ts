import { readFile } from 'node:fs/promises';
import { Deadline } from './deadline.ts';
import { SharedRuns, project, valuesOf } from './streams.ts';
import { importSpecifiers } from './imports.ts';
import { bundleProgram, isBroken, programPath, type ProgramStyle } from './programs.ts';
import type { Capability } from './registry.ts';
import { runInSandbox, type Shape } from './sandbox/quickjs.ts';

// Every decision about what an agent may do, and every run. The runtime
// reaches the user only through RuntimeUi: it asks, shows output, and says
// what changed. How that looks is the app's business.

export type Rule = 'allow' | 'ask' | 'deny';
export type Policy = { read: Rule; readSensitive: Rule; mutating: 'allow' | 'ask' };
export const DEFAULT_POLICY: Policy = { read: 'allow', readSensitive: 'ask', mutating: 'ask' };

export type Agent = { name: string; groups: string[]; policy: Policy };

/**
 * What the user said "always" to, per agent. A grant covers what was asked
 * about and nothing else: reading output derived only from these capabilities
 * (projections named "<cap>#<projection>"), or running these changes. Policy
 * rules stay agent-wide, and only the user sets them.
 */
export type Grants = { reads: Set<string>; changes: Set<string> };

/** Which grants a policy rule's change clears: setting a rule starts it over. */
export type GrantKind = keyof Grants;

/** "root" is the user, running a program directly. */
export const ROOT = 'root';

/** How a target names a capability rather than a program: "caps/<group>/<name>". */
const CAPABILITY_PREFIX = 'caps/';

export type Choice = { id: string; label: string };

/** A question only the runtime can raise: approvals and reads. */
export type Approval = {
	text: string;
	choices: Choice[];
	/** What is being sent or changed, shown with the question. */
	detail?: string;
	/** Whether a spoken answer may settle it. Changes and private data leaving the network need a key or a click. */
	voice: boolean;
};

/** How the runtime reaches the user. */
export type RuntimeUi = {
	/** Asks and resolves with the id of the chosen choice. An aborted `signal` answers "no". */
	ask(approval: Approval, signal?: AbortSignal): Promise<string>;
	/** Shows an output to the user. `readBy` names the agent that received it too. */
	show(title: string, value: unknown, readBy?: string): void;
	/** Says something the user should know, such as a policy change. */
	say(text: string): void;
	/** A program's console output: the user's screen, never the agent. */
	log(who: string, text: string): void;
};

/** A user who sees nothing and refuses every request: for evals and tests where nobody is there. */
export const HEADLESS: RuntimeUi = {
	ask: async () => 'no',
	show: () => { },
	say: () => { },
	log: () => { },
};

/** What a run touched, for deciding where its output may go. `declined`: refusals the runtime wrote, safe to show any agent. */
export type Taint = { sensitive: boolean; caps: Set<string>; declined: string[] };

export function newTaint(): Taint {
	return { sensitive: false, caps: new Set(), declined: [] };
}

/** Wraps a wait on the user, so a run's time limit stops counting meanwhile. */
export type Hold = <T>(waiting: Promise<T>) => Promise<T>;

/**
 * A run's time limit, or two: `one`, how long to wait for a value, and
 * `many`, how long to keep sampling a run that gives many once its first
 * value has arrived.
 */
export type Limit = number | { one: number; many: number };

const withoutHolding: Hold = (waiting) => waiting;

/** Which program or capability to run, and for whom. */
export type RunTarget = {
	/** The agent the run is checked against, or ROOT. */
	who: string;
	/** Whose home the program is in. */
	owner: string;
	/** A program name, or "caps/<group>/<name>". */
	name: string;
	input?: unknown;
};

export type RunRequest = RunTarget & {
	signal: AbortSignal;
	/** Collects what the output is derived from. */
	taint: Taint;
	/** Wraps every wait on the user. */
	hold?: Hold;
	/** Told, once the run starts, whether it gives many values and which schemas it declares. */
	onStart?: (shape: Shape) => void;
};

export type CollectRequest = RunTarget & {
	/** Stop after this many values. */
	maxValues?: number;
	limit?: Limit;
};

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
	taint: Taint;
	ending: Ending;
	/** The schemas the run declares, as zod source, once it has started. */
	schema: string | undefined;
	/** The time limit it ran under, in milliseconds. */
	limit: number;
};

/** The reason a run's signal is aborted with when its time limit passes. */
const TIME_LIMIT_PASSED = Symbol('time limit passed');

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

/** A run stopped by its time limit isn't a failure: it gave what it had. */
function endingAfterError(error: unknown, signal: AbortSignal): Ending {
	if (signal.reason === TIME_LIMIT_PASSED) {
		return { kind: 'timed-out' };
	}
	return { kind: 'failed', error };
}

function endingAfterStop(signal: AbortSignal): Ending {
	if (signal.reason === TIME_LIMIT_PASSED) {
		return { kind: 'timed-out' };
	}
	return { kind: 'complete' };
}

export class Runtime {
	readonly agents = new Map<string, Agent>();
	/** Each agent's "always" answers. */
	private readonly grants = new Map<string, Grants>();
	/** Capability runs that change nothing, shared by everyone reading the same input. */
	readonly shared = new SharedRuns();
	/** How programs give values over time: RxJS Observables, or async generators, which may not import RxJS. */
	programStyle: ProgramStyle = 'rxjs';

	constructor(
		readonly caps: Map<string, Capability>,
		private readonly ui: RuntimeUi,
	) { }

	// ─── Agents ────────────────────────────────────────────────────────────────

	capsFor(who: string): Capability[] {
		const agent = this.agents.get(who);
		const allCaps = [...this.caps.values()];
		if (who === ROOT) {
			return allCaps;
		}
		return allCaps.filter((cap) => agent !== undefined && agent.groups.includes(cap.group));
	}

	// ─── Running programs ──────────────────────────────────────────────────────

	/**
	 * Runs one of `owner`'s programs, or a capability directly. Capabilities it
	 * starts are checked against `who`'s groups and policy; mutating ones ask first.
	 */
	async *run(request: RunRequest): AsyncGenerator<unknown> {
		const { who, owner, name, input, signal, taint, onStart } = request;
		const hold = request.hold ?? withoutHolding;

		// A target is "<group>/<name>", or "<group>/<name>#<projection>" for a projection of it.
		const openCapability = async (target: string, capInput: unknown) => {
			const [capName = '', projectionName] = target.split('#');
			const cap = this.capsFor(who).find((candidate) => candidate.name === capName);
			if (!cap) {
				throw new Error(`"caps/${capName}" isn't available to ${who}.`);
			}
			const projection = projectionName === undefined ? undefined : cap.invokable.projections[projectionName];
			const projectionInfo = projectionName === undefined ? undefined : cap.projections[projectionName];
			if (projectionName !== undefined && (!projection || !projectionInfo)) {
				throw new Error(`"caps/${capName}" has no projection "${projectionName}".`);
			}
			await this.askBeforeStarting({ who, cap, input: capInput, taint, signal, hold });

			const run = this.shared.open(cap, capInput);
			if (!projection || !projectionInfo) {
				taint.caps.add(cap.name);
				if (cap.invokable.sensitive) {
					taint.sensitive = true;
				}
				return valuesOf(run, signal);
			}

			// A projection taints as itself: one marked not sensitive is readable even where its capability isn't.
			taint.caps.add(target);
			if (projectionInfo.sensitive) {
				taint.sensitive = true;
			}
			const declassifies = cap.invokable.sensitive && !projectionInfo.sensitive;
			const errors = declassifies
				? {
					kind: 'hidden' as const,
					replacement: () => new Error(`caps/${target} failed. Its error may hold private data, so only the user sees it.`),
					report: (error: unknown) => this.ui.log(who, `caps/${target} failed: ${error instanceof Error ? error.message : String(error)}`),
				}
				: { kind: 'shown' as const };
			return valuesOf(project(run, projection, errors), signal);
		};

		// A capability is an invokable too, so it runs without a program around it.
		if (name.startsWith(CAPABILITY_PREFIX)) {
			const capName = name.slice(CAPABILITY_PREFIX.length);
			const cap = this.caps.get(capName);
			if (cap && onStart) {
				onStart({ many: cap.many, schema: cap.schemaSource });
			}
			yield* await openCapability(capName, input);
			return;
		}

		const source = await readFile(programPath(owner, name)).catch(() => undefined);
		if (!source) {
			throw new Error(`There is no program "${name}". Write it with write_program first.`);
		}
		if (isBroken(owner, name)) {
			throw new Error(`~/${name}.ts has type errors. Fix them with write_program before running it.`);
		}

		const log = (text: string) => {
			this.ui.log(who, `~/${name}.ts: ${text.slice(0, 500)}`);
		};
		const bundle = await bundleProgram(owner, name, this.caps, this.programStyle);
		const host = { open: openCapability, log, ...(onStart ? { started: onStart } : {}) };
		yield* runInSandbox(bundle, input, host, signal);
	}

	/**
	 * Projections `who` may read of the capabilities a program imports, as
	 * import lines ready to copy: for a withheld run, so the agent knows what
	 * it could read instead. Read from the program's source and the programs
	 * it imports, never from what a run touched, so it is the same however
	 * the run went.
	 */
	async readableInstead(who: string, owner: string, name: string): Promise<string[]> {
		const reachable = new Map(this.capsFor(who).map((cap) => [cap.name, cap]));
		const imported = new Set<string>();
		if (name.startsWith(CAPABILITY_PREFIX)) {
			imported.add(name.slice(CAPABILITY_PREFIX.length));
		} else {
			await this.collectImports(owner, name, imported, new Set());
		}

		const lines: string[] = [];
		for (const capName of [...imported].sort()) {
			const cap = reachable.get(capName);
			if (!cap) {
				continue;
			}
			const readable = Object.entries(cap.projections)
				.filter(([, projection]) => !projection.sensitive)
				.map(([projectionName]) => projectionName);
			const hidesSomething = cap.invokable.sensitive || Object.values(cap.projections).some((projection) => projection.sensitive);
			if (readable.length > 0 && hidesSomething) {
				lines.push(`import { ${readable.join(', ')} } from 'caps/${capName}';`);
			}
		}
		return lines;
	}

	/** The capabilities a program imports, following the programs it imports in the same home. */
	private async collectImports(owner: string, name: string, imported: Set<string>, visited: Set<string>) {
		if (visited.has(name)) {
			return;
		}
		visited.add(name);
		const source = await readFile(programPath(owner, name), 'utf8').catch(() => '');
		for (const specifier of importSpecifiers(source)) {
			const capability = /^caps\/([\w-]+\/[\w-]+)/.exec(specifier);
			if (capability) {
				imported.add(capability[1]!);
				continue;
			}
			const program = /^\.\/([a-z][a-z0-9-]*)(\.ts|\.js)?$/.exec(specifier);
			if (program) {
				await this.collectImports(owner, program[1]!, imported, visited);
			}
		}
	}

	/** Asks the user where policy says to, before a capability starts. Throws if refused. */
	private async askBeforeStarting(request: { who: string; cap: Capability; input: unknown; taint: Taint; signal: AbortSignal; hold: Hold }) {
		const { who, cap, input, taint, signal, hold } = request;
		const { effect, external, description } = cap.invokable;

		const decline = (message: string) => {
			taint.declined.push(message);
			return new Error(message);
		};

		let shownInput: string | undefined;
		if (input !== undefined && input !== null) {
			shownInput = JSON.stringify(input, null, 2);
		}

		const sendsPrivateDataOut = external && taint.sensitive && cap.invokable.input !== undefined;
		if (sendsPrivateDataOut) {
			const approval: Approval = {
				text: `${who} wants to send data that may come from private data to ${cap.name}, which leaves your network.`,
				choices: [
					{ id: 'once', label: 'allow once' },
					{ id: 'no', label: 'no' },
				],
				voice: false,
			};
			if (shownInput) {
				approval.detail = shownInput;
			}
			const answer = await hold(this.ui.ask(approval, signal));
			if (answer !== 'once') {
				throw decline(`The user declined sending private data to ${cap.name}.`);
			}
		}

		if (effect === 'none') {
			return;
		}
		const agent = this.agents.get(who);
		const mayChange = agent?.policy.mutating === 'allow' || this.grantsOf(who).changes.has(cap.name);
		if (effect === 'mutating' && mayChange) {
			return;
		}

		let choices: Choice[];
		if (effect === 'destructive' || !agent) {
			choices = [
				{ id: 'once', label: 'yes' },
				{ id: 'no', label: 'no' },
			];
		} else {
			choices = [
				{ id: 'once', label: 'yes' },
				{ id: 'always', label: `always for ${who}` },
				{ id: 'no', label: 'no' },
			];
		}

		let verb = 'wants to';
		if (effect === 'destructive') {
			verb = 'wants to do something that may lose data';
		}

		// Changes need a key or a click: a misheard "yes" mustn't restart anything.
		const approval: Approval = {
			text: `${who} ${verb}: ${description.toLowerCase()} (${cap.name})`,
			choices,
			voice: false,
		};
		if (shownInput) {
			approval.detail = shownInput;
		}
		const answer = await hold(this.ui.ask(approval, signal));

		if (answer === 'always' && agent) {
			this.grantsOf(who).changes.add(cap.name);
			this.ui.say(`${who} may now ${description.toLowerCase()} (${cap.name}) without asking. Undo with: policy ${who} mutating ask`);
		}
		if (answer === 'no') {
			throw decline(`The user declined: ${description}.`);
		}
	}

	/** Whether `who` may read what `taint` describes without being asked. A run that read nothing is always readable. */
	readable(who: string, taint: Taint): boolean {
		const agent = this.agents.get(who);
		if (!agent || taint.caps.size === 0) {
			return true;
		}
		const rule = taint.sensitive ? agent.policy.readSensitive : agent.policy.read;
		if (rule === 'deny') {
			return false;
		}
		return rule === 'allow' || this.grantedReading(who, taint);
	}

	/** Clears what the user said "always" to: setting a policy rule starts it over. */
	revoke(who: string, kind: GrantKind) {
		this.grantsOf(who)[kind].clear();
	}

	/** The capabilities `who` was granted, for listing. */
	granted(who: string): { reads: string[]; changes: string[] } {
		const grants = this.grantsOf(who);
		return { reads: [...grants.reads].sort(), changes: [...grants.changes].sort() };
	}

	private grantsOf(who: string): Grants {
		let grants = this.grants.get(who);
		if (!grants) {
			grants = { reads: new Set(), changes: new Set() };
			this.grants.set(who, grants);
		}
		return grants;
	}

	/** Whether every capability the run read was granted: one ungranted source is enough to ask. */
	private grantedReading(who: string, taint: Taint): boolean {
		const { reads } = this.grantsOf(who);
		return [...taint.caps].every((capName) => reads.has(capName));
	}

	/**
	 * Decides whether `who` may read an output derived from `taint`, asking if
	 * policy says so. The user sees the output either way.
	 */
	async mayRead(who: string, value: unknown, taint: Taint, title: string): Promise<boolean> {
		const agent = this.agents.get(who);
		if (!agent) {
			return true;
		}
		const policyKey = taint.sensitive ? 'readSensitive' : 'read';
		const rule = agent.policy[policyKey];

		if (rule === 'deny') {
			this.ui.show(title, value);
			return false;
		}
		if (rule === 'allow' || this.grantedReading(who, taint)) {
			this.ui.show(title, value, who);
			return true;
		}
		this.ui.show(title, value);

		const what = taint.sensitive ? 'private data' : 'this';
		const sources = [...taint.caps].join(', ');
		const answer = await this.ui.ask({
			text: `${who} wants to read ${what} from ${sources}.`,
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
			const { reads } = this.grantsOf(who);
			for (const capName of taint.caps) {
				reads.add(capName);
			}
			const command = policyKey === 'read' ? 'read' : 'read-sensitive';
			this.ui.say(`${who} may now read from ${sources} without asking. Undo with: policy ${who} ${command} ask`);
		}
		return answer !== 'no';
	}

	/**
	 * Runs a program until it has given `maxValues` values or its time limit
	 * has passed, and says how it ended. Never throws.
	 *
	 * The flow:
	 *   1. A Deadline starts with the limit for one value. When the run starts
	 *      and says it gives many, `onStart` switches it to the limit for many.
	 *      Every wait on the user pauses it (`hold`).
	 *   2. The loop pulls values, each pull raced against the abort, so a
	 *      capability that ignores its signal can't hold the turn past the limit.
	 *   3. Whatever happens, `finally` stops the deadline, aborts the run, and
	 *      closes the iterator without waiting for it.
	 *   4. The ending is read from where the loop left off and from the signal's
	 *      abort reason, which says whether the time limit stopped it.
	 */
	async collect(request: CollectRequest): Promise<CollectResult> {
		const { maxValues = 10, limit = 4000 } = request;
		const controller = new AbortController();
		const signal = controller.signal;
		const taint = newTaint();
		const values: unknown[] = [];

		const deadline = new Deadline(startingLimitMs(limit), () => {
			controller.abort(TIME_LIMIT_PASSED);
		});

		let shape: Shape | undefined;
		const onStart = (startedShape: Shape) => {
			shape = startedShape;
		};
		const onFirstValue = () => {
			if (shape?.many) {
				deadline.leave(samplingMs(limit));
			}
		};

		const aborted = new Promise<'aborted'>((resolve) => {
			signal.addEventListener('abort', () => resolve('aborted'), { once: true });
		});

		const iterator = this.run({
			who: request.who,
			owner: request.owner,
			name: request.name,
			input: request.input,
			signal,
			taint,
			hold: (waiting) => deadline.pauseWhile(waiting),
			onStart,
		});

		let ending: Ending;
		deadline.start();
		try {
			ending = await pullValues(iterator, values, maxValues, aborted, signal, onFirstValue);
		} catch (error) {
			ending = endingAfterError(error, signal);
		} finally {
			deadline.stop();
			controller.abort();
			// Not awaited: it may be stuck in a capability. The abort tells that capability to stop.
			iterator.return(undefined).catch(() => { });
		}

		return { values, taint, ending, schema: shape?.schema, limit: deadline.limitMs };
	}
}

/** Pulls values into `values` until there are `maxValues`, the run ends, or it is aborted. */
async function pullValues(
	iterator: AsyncGenerator<unknown>,
	values: unknown[],
	maxValues: number,
	aborted: Promise<'aborted'>,
	signal: AbortSignal,
	onFirstValue: () => void,
): Promise<Ending> {
	while (values.length < maxValues) {
		const pending = iterator.next();
		// If it loses the race, its later failure is nobody's to handle.
		pending.catch(() => { });
		const next = await Promise.race([pending, aborted]);
		if (next === 'aborted') {
			return endingAfterStop(signal);
		}
		if (next.done) {
			return { kind: 'complete' };
		}
		values.push(next.value);
		if (values.length === 1) {
			onFirstValue();
		}
	}
	return { kind: 'complete' };
}
