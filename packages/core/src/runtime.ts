import { Deadline } from './deadline.ts';
import { take, type Observable, type Subscription } from 'rxjs';
import { SharedRuns, fromLater, fromRun, project } from './streams.ts';
import { importSpecifiers } from './imports.ts';
import type { Gives } from './define.ts';
import { Programs } from './programs.ts';
import { memoryStore, type Dirs, type Store, type Table } from './store.ts';
import { asAgent, Overrides, decide, hasFloor, isGated, principalName, strictest, type Action, type Agent, type Principal, type Rule, type Subject } from './policy.ts';
import type { CatalogueEntry } from './registry.ts';
import { runInSandbox, type Shape } from './sandbox/quickjs.ts';

// Every decision about what an agent may do, and every run. The runtime
// reaches the user only through RuntimeUi: it asks, shows output, and says
// what changed. How that looks is the app's business.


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
	/** A note beside `who`'s lines, for the user only. `detail` unfolds under it. */
	log(who: string, text: string, detail?: string): void;
};

/** A user who sees nothing and refuses every request: for evals and tests where nobody is there. */
export const HEADLESS: RuntimeUi = {
	ask: async () => 'no',
	show: () => { },
	say: () => { },
	log: () => { },
};

/**
 * What output carries. `sensitive`: private data. `untrusted`: outside text,
 * such as mail, news or a web page, which could carry instructions.
 */
export type Label = 'sensitive' | 'untrusted';

/**
 * What a run touched, for deciding where its output may go: its labels, and
 * the capabilities and projections it read. `declined`: refusals the runtime
 * wrote, safe to show any agent.
 */
export type Taint = { labels: Set<Label>; caps: Set<string>; declined: string[] };

export function newTaint(): Taint {
	return { labels: new Set(), caps: new Set(), declined: [] };
}

/**
 * What an agent's conversation holds: the labels and sources of every output
 * it has read. Each run of the agent starts from these labels, so what it read
 * earlier still counts; a withheld run adds nothing. Only starting the
 * conversation fresh clears them.
 */
export type Context = { labels: Set<Label>; sources: Set<string> };

/** Where the agent's model runs: what it reads is sent there. */
export type ModelLocation = 'local' | 'external';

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
	/** Who the run is checked against: an agent, or the user. */
	who: Principal;
	/** Whose home the program is in. */
	owner: string;
	/** A program name, or "caps/<group>/<name>". */
	name: string;
	input?: unknown;
};

/**
 * What the runtime hands a sink: a capability or a program, resolved for one
 * principal, which the sink opens without knowing which it was given. The
 * sinks today are an agent's run_program (`collect`), a view, and the user's
 * own /run; a trigger would be another.
 *
 * Labels are not on it. A capability's are the developer's; a program has
 * none of its own. Either way they reach the sink through the taint each
 * open fills in.
 */
export type Invokable = {
	/**
	 * What it gives and its schemas, known before it opens: a capability's
	 * own, or what a program's last save recorded. Absent for a program whose
	 * kind its types don't say.
	 */
	shape?: Shape;
	/** A run, started when its values are subscribed to. Every capability it calls is checked against the principal it was resolved for. */
	open(input: unknown, run: OpenOptions): Opened;
};

export type OpenOptions = {
	/** Collects what the output is derived from. */
	taint: Taint;
	/** Wraps every wait on the user. */
	hold?: Hold;
};

export type Opened = {
	/** The run's values. Subscribing starts the run, unsubscribing ends it, and a run that fails errors here. */
	values: Observable<unknown>;
	/** What it gives and its schemas, once it has started. A run that fails before then never says. */
	started: Promise<Shape>;
};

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

/** How a target is named to the user: a capability as itself, a program as its file. */
export function targetLabel(target: string): string {
	if (target.startsWith(CAPABILITY_PREFIX)) {
		return target;
	}
	return `~/${target}.ts`;
}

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


export class Runtime {
	/** Agents by name. After changing one in place, set it again, so the store sees the change. */
	readonly agents: Table<Agent>;
	/** Rules for single capabilities, per agent: "always" answers, and what the user set. */
	readonly overrides: Overrides;
	/** The agents' programs, in their homes. */
	readonly programs: Programs;
	/** Capability runs that change nothing, shared by everyone reading the same input. */
	readonly shared = new SharedRuns();
	/** Where agents' model runs. External unless set, as a capability is. */
	model: ModelLocation = 'external';
	/** Each agent's conversation, as labels and sources. */
	private readonly contexts: Table<Context>;

	/**
	 * `dirs`: where its capabilities and its agents' homes are. `store`: what
	 * it remembers. Two runtimes share nothing unless they are given the same store.
	 */
	constructor(
		readonly caps: Map<string, CatalogueEntry>,
		private readonly ui: RuntimeUi,
		dirs: Dirs,
		readonly store: Store = memoryStore(),
	) {
		this.agents = store.agents;
		this.overrides = new Overrides(store.overrides);
		this.contexts = store.contexts;
		this.programs = new Programs(dirs, store.programs, caps);
	}

	// ─── Agents ────────────────────────────────────────────────────────────────

	/** Whether this is an agent the runtime holds: any other reaches nothing and reads nothing. */
	private isKnown(agent: Agent): boolean {
		return this.agents.get(agent.name) === agent;
	}

	capsFor(who: Principal): CatalogueEntry[] {
		const allCaps = [...this.caps.values()];
		if (who.kind === 'user') {
			return allCaps;
		}
		if (!this.isKnown(who.agent)) {
			return [];
		}
		return allCaps.filter((cap) => who.agent.groups.includes(cap.group));
	}

	// ─── Contexts ──────────────────────────────────────────────────────────────

	/** What an agent's conversation holds. */
	contextOf(agent: Agent): Context {
		return this.contexts.get(agent.name) ?? { labels: new Set(), sources: new Set() };
	}

	/** The agent read output derived from `taint`: its conversation now holds that too. */
	absorb(agent: Agent, taint: Taint) {
		if (!this.isKnown(agent)) {
			return;
		}
		const held = this.contextOf(agent);
		this.contexts.set(agent.name, {
			labels: new Set([...held.labels, ...taint.labels]),
			sources: new Set([...held.sources, ...taint.caps]),
		});
	}

	/** Forgets what an agent's conversation held, for a conversation started fresh. */
	startFresh(agentName: string) {
		this.contexts.delete(agentName);
	}

	/** Labels a run holds: its own, and for an agent, its conversation's. */
	private labelsOf(who: Principal, taint: Taint): Set<Label> {
		const labels = new Set(taint.labels);
		if (who.kind === 'agent' && this.isKnown(who.agent)) {
			for (const label of this.contextOf(who.agent).labels) {
				labels.add(label);
			}
		}
		return labels;
	}

	/** A capability, or a projection of it ("<cap>#<projection>"), as the policy sees it. */
	private subjectOf(name: string): Subject | undefined {
		const [capName = '', projectionName] = name.split('#');
		const cap = this.caps.get(capName);
		if (!cap) {
			return undefined;
		}
		const { effect, approval } = cap.capability;
		const sensitive = projectionName === undefined ? cap.capability.sensitive : cap.projections[projectionName]?.sensitive;
		if (sensitive === undefined) {
			return undefined;
		}
		return { name, sensitive, effect, approval };
	}

	/** What `agent` may do with the named capability or projection. One the runtime doesn't know is denied. */
	decide(agent: Agent, subjectName: string, action: Action): Rule {
		const subject = this.subjectOf(subjectName);
		if (!subject || !this.isKnown(agent)) {
			return 'deny';
		}
		return decide(agent, subject, action, this.overrides);
	}

	/**
	 * Each source a run read, with what `agent` may do about reading it. In a
	 * run that holds private data every source is judged as private: mixed
	 * with it, a source that isn't private on its own is part of private
	 * output, so allowing one private capability doesn't cover the mix.
	 */
	private readRules(agent: Agent, taint: Taint): { source: string; rule: Rule }[] {
		const mixedWithPrivateData = taint.labels.has('sensitive');
		return [...taint.caps].map((source) => {
			const subject = this.subjectOf(source);
			if (!subject || !this.isKnown(agent)) {
				return { source, rule: 'deny' as const };
			}
			const judged = mixedWithPrivateData ? { ...subject, sensitive: true } : subject;
			return { source, rule: decide(agent, judged, 'read', this.overrides) };
		});
	}

	// ─── Invokables ────────────────────────────────────────────────────────────

	/**
	 * Resolves a name to something a sink can open: "caps/<group>/<name>" (or
	 * "caps/<group>/<name>#<projection>") is a capability, anything else one of
	 * `owner`'s programs. Never throws: what is missing or not allowed fails
	 * when opened, where the sink already handles a failed run.
	 */
	resolve(who: Principal, owner: string, name: string): Invokable {
		if (name.startsWith(CAPABILITY_PREFIX)) {
			return this.capabilityInvokable(who, name.slice(CAPABILITY_PREFIX.length));
		}
		return this.programInvokable(who, owner, name);
	}

	/** A capability or one of its projections, run directly, without a program around it. */
	private capabilityInvokable(who: Principal, target: string): Invokable {
		const [capName = '', projectionName] = target.split('#');
		const cap = this.capsFor(who).find((candidate) => candidate.name === capName);
		const invokable: Invokable = {
			open: (input, run) => {
				const values = this.openCapability(who, target, input, run);
				return { values, started: invokable.shape ? Promise.resolve(invokable.shape) : NEVER_STARTED };
			},
		};
		if (cap) {
			const projection = projectionName === undefined ? undefined : cap.projections[projectionName];
			const schema = projection ? [cap.schemas.input ? `input: ${cap.schemas.input}` : '', `output: ${projection.output}`].filter(Boolean).join('\n') : cap.schemaSource;
			invokable.shape = { gives: cap.gives, schema };
		}
		return invokable;
	}

	/**
	 * One of `owner`'s programs, run in the sandbox. Its shape is what its
	 * last save recorded: a promise made from its types, which the run
	 * confirms when it starts (`started`).
	 */
	private programInvokable(who: Principal, owner: string, name: string): Invokable {
		const recorded = this.programs.shapeOf(owner, name);
		return {
			...(recorded ? { shape: recorded } : {}),
			open: (input, run) => {
				let started!: (shape: Shape) => void;
				const shape = new Promise<Shape>((resolve) => (started = resolve));
				const values = fromRun((signal) => this.runProgram(who, owner, name, input, run, signal, started));
				return { values, started: shape };
			},
		};
	}

	/** The sandbox's edge: a program is pulled, one value at a time, since only JSON crosses into QuickJS. */
	private async *runProgram(
		who: Principal,
		owner: string,
		name: string,
		input: unknown,
		run: OpenOptions,
		signal: AbortSignal,
		started: (shape: Shape) => void,
	): AsyncGenerator<unknown> {
		const source = await this.programs.read(owner, name);
		if (source === undefined) {
			throw new Error(`There is no program "${name}". Write it with write_program first.`);
		}
		if (this.programs.isBroken(owner, name)) {
			throw new Error(`~/${name}.ts has type errors. Fix them with write_program before running it.`);
		}

		const log = (text: string) => {
			this.ui.log(principalName(who), `~/${name}.ts: ${text.slice(0, 500)}`);
		};
		const bundle = await this.programs.bundle(owner, name);
		const host = { open: (target: string, capInput: unknown) => this.openCapability(who, target, capInput, run), log, started };
		yield* runInSandbox(bundle, input, host, signal);
	}

	/**
	 * The single gate: every capability call goes through here, whether a sink
	 * opened the capability directly or a program called it. The target is
	 * "<group>/<name>", or "<group>/<name>#<projection>" for a projection of it.
	 * Checks who may reach it, asks where policy or a flow rule says to, then
	 * records what the run now holds.
	 */
	private openCapability(who: Principal, target: string, capInput: unknown, run: OpenOptions): Observable<unknown> {
		return fromLater((signal) => this.admit(who, target, capInput, run, signal));
	}

	/** The gate's checks, in order. Resolves with the values once the call may start; rejects to refuse it. */
	private async admit(who: Principal, target: string, capInput: unknown, run: OpenOptions, signal: AbortSignal): Promise<Observable<unknown>> {
		const { taint } = run;
		const hold = run.hold ?? withoutHolding;
		const whoName = principalName(who);
		const [capName = '', projectionName] = target.split('#');
		const cap = this.capsFor(who).find((candidate) => candidate.name === capName);
		if (!cap) {
			throw new Error(`"caps/${capName}" isn't available to ${whoName}.`);
		}
		const projection = projectionName === undefined ? undefined : cap.capability.projections[projectionName];
		const projectionInfo = projectionName === undefined ? undefined : cap.projections[projectionName];
		if (projectionName !== undefined && (!projection || !projectionInfo)) {
			throw new Error(`"caps/${capName}" has no projection "${projectionName}".`);
		}
		await this.askBeforeStarting({ who, cap, input: capInput, taint, signal, hold });

		const shared = this.shared.open(cap, capInput);
		// Outside text stays outside text through a projection.
		if (cap.capability.untrusted) {
			taint.labels.add('untrusted');
		}
		if (!projection || !projectionInfo) {
			taint.caps.add(cap.name);
			if (cap.capability.sensitive) {
				taint.labels.add('sensitive');
			}
			return shared;
		}

		// A projection taints as itself: one marked not sensitive is readable even where its capability isn't.
		taint.caps.add(target);
		if (projectionInfo.sensitive) {
			taint.labels.add('sensitive');
		}
		const declassifies = cap.capability.sensitive && !projectionInfo.sensitive;
		const errors = declassifies
			? {
				kind: 'hidden' as const,
				replacement: () => new Error(`caps/${target} failed. Its error may hold private data, so only the user sees it.`),
				report: (error: unknown) => this.ui.log(whoName, `caps/${target} failed: ${error instanceof Error ? error.message : String(error)}`),
			}
			: { kind: 'shown' as const };
		return project(shared, projection, errors);
	}

	/**
	 * Projections `agent` may read of the capabilities a program imports, as
	 * import lines ready to copy: for a withheld run, so the agent knows what
	 * it could read instead. Read from the program's source and the programs
	 * it imports, never from what a run touched, so it is the same however
	 * the run went.
	 */
	async readableInstead(agent: Agent, owner: string, name: string): Promise<string[]> {
		const reachable = new Map(this.capsFor({ kind: 'agent', agent }).map((cap) => [cap.name, cap]));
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
			const readsOf = (subjectName: string) => this.decide(agent, subjectName, 'read');
			const readable = Object.keys(cap.projections).filter((projectionName) => readsOf(`${capName}#${projectionName}`) === 'allow');
			const hidesSomething = [capName, ...Object.keys(cap.projections).map((projectionName) => `${capName}#${projectionName}`)].some((subjectName) => readsOf(subjectName) !== 'allow');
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
		const source = (await this.programs.read(owner, name)) ?? '';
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

	/** Asks the user where policy says to, before a capability starts. Throws if refused or denied. */
	private async askBeforeStarting(request: { who: Principal; cap: CatalogueEntry; input: unknown; taint: Taint; signal: AbortSignal; hold: Hold }) {
		const { who, cap, input, taint, signal, hold } = request;
		const { effect, external, description } = cap.capability;
		const whoName = principalName(who);

		const decline = (message: string) => {
			taint.declined.push(message);
			return new Error(message);
		};

		let shownInput: string | undefined;
		if (input !== undefined && input !== null) {
			shownInput = JSON.stringify(input, null, 2);
		}

		// Flow rule 1: once private data is held, any call that leaves the network
		// asks. With no input, whether it calls at all can still tell the outside something.
		const labels = this.labelsOf(who, taint);
		if (external && labels.has('sensitive')) {
			if (who.kind === 'agent' && this.decide(who.agent, cap.name, 'send') === 'deny') {
				throw decline(`${whoName} may not send private data to ${cap.name}: the user's policy denies it.`);
			}
			const what = cap.capability.input === undefined
				? `call ${cap.name}, which leaves your network, after reading private data. Whether it calls can depend on that data.`
				: `send data that may come from private data to ${cap.name}, which leaves your network.`;
			const approval: Approval = {
				text: `${whoName} wants to ${what}`,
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

		const subject = this.subjectOf(cap.name)!;
		if (!isGated(subject)) {
			return;
		}
		// The user running something still asks: a mistyped command mustn't restart anything.
		let rule = who.kind === 'agent' ? this.decide(who.agent, cap.name, 'change') : 'ask';
		// Flow rule 2: after reading outside text, a change asks whatever policy allows,
		// since the text could have asked for it.
		const steerable = effect !== 'none' && labels.has('untrusted');
		if (steerable) {
			rule = strictest([rule, 'ask']);
		}
		if (rule === 'allow') {
			return;
		}
		if (rule === 'deny') {
			throw decline(`${whoName} may not ${description.toLowerCase()} (${cap.name}): the user's policy denies it.`);
		}

		const choices: Choice[] = [{ id: 'once', label: 'yes' }];
		if (who.kind === 'agent' && !hasFloor(subject) && !steerable) {
			choices.push({ id: 'always', label: `always for ${whoName}` });
		}
		choices.push({ id: 'no', label: 'no' });

		let verb = 'wants to';
		if (effect === 'destructive') {
			verb = 'wants to do something that may lose data';
		}
		const why = steerable ? ', after reading outside text that could have asked for it' : '';

		// Changes need a key or a click: a misheard "yes" mustn't restart anything.
		const approval: Approval = {
			text: `${whoName} ${verb}: ${description.toLowerCase()} (${cap.name})${why}`,
			choices,
			voice: false,
		};
		if (shownInput) {
			approval.detail = shownInput;
		}
		const answer = await hold(this.ui.ask(approval, signal));

		if (answer === 'always' && who.kind === 'agent') {
			this.overrides.set(whoName, cap.name, 'change', 'allow');
			this.ui.say(`${whoName} may now ${description.toLowerCase()} (${cap.name}) without asking. Undo with: /reset @${whoName} caps/${cap.name}`);
		}
		if (answer === 'no') {
			throw decline(`The user declined: ${description}.`);
		}
	}

	/**
	 * Whether `agent` may read what `taint` describes without being asked: every
	 * source it read allows it. A run that read nothing is readable; an agent
	 * the runtime doesn't hold reads nothing.
	 */
	readable(agent: Agent, taint: Taint): boolean {
		return this.readRule(agent, taint) === 'allow';
	}

	/**
	 * Whether `agent` may read output derived from `taint`: the strictest rule
	 * across its sources. Decides and touches nothing: showing the output and
	 * asking the user are `mayRead`'s.
	 */
	readRule(agent: Agent, taint: Taint): Rule {
		if (!this.isKnown(agent)) {
			return 'deny';
		}
		return strictest(this.readRules(agent, taint).map(({ rule }) => rule));
	}

	/**
	 * Delivers an output to an agent's conversation, as the read rule allows:
	 * shows it to the user either way, asks about the sources whose rule says
	 * to ask, and records what the conversation now holds. One method, so a
	 * sink can't hand an agent output without the record that it has it.
	 */
	async mayRead(agent: Agent, value: unknown, taint: Taint, title: string): Promise<boolean> {
		const rule = this.readRule(agent, taint);
		const rules = this.readRules(agent, taint);
		if (rule === 'deny') {
			this.ui.show(title, value);
			return false;
		}
		if (rule === 'allow') {
			this.ui.show(title, value, agent.name);
			this.absorb(agent, taint);
			return true;
		}
		this.ui.show(title, value);

		const asking = rules.filter(({ rule }) => rule === 'ask').map(({ source }) => source);
		const asksAboutPrivateData = taint.labels.has('sensitive');
		const what = asksAboutPrivateData ? 'private data' : 'this';
		const sources = asking.join(', ');
		// What is already allowed is named too: the question is about the output, which mixes them.
		const allowed = rules.filter(({ rule }) => rule === 'allow').map(({ source }) => source);
		const mixedWith = allowed.length > 0 ? `, mixed with ${allowed.join(', ')}, which it may already read` : '';
		// The model is a sink too: what the agent reads goes to it.
		const offMachine = asksAboutPrivateData && this.model === 'external' ? ' Its model runs off this machine, so reading it sends it there.' : '';
		const answer = await this.ui.ask({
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
				this.overrides.set(agent.name, source, 'read', 'allow');
			}
			const undo = asking.map((source) => `/reset @${agent.name} caps/${source}`).join('; ');
			this.ui.say(`${agent.name} may now read from ${sources} without asking. Undo with: ${undo}`);
		}
		if (answer === 'no') {
			return false;
		}
		this.absorb(agent, taint);
		return true;
	}

	// ─── Sinks ─────────────────────────────────────────────────────────────────
	//
	// A sink opens an invokable and turns its values into what its reader
	// receives. Two are here: `deliver`, whose reader is an agent's
	// conversation, and `collect`, which gathers values for a caller that is
	// allowed to see them all (the user's /run, and `deliver` itself). A view is
	// the third, in the surface, since its reader is the user's screen.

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
	async deliver(agent: Agent, request: DeliverRequest): Promise<Delivery> {
		const { name } = request;
		const title = targetLabel(name);
		const invokable = this.resolve(asAgent(agent), agent.name, name);
		const run = await this.collect({ who: asAgent(agent), owner: agent.name, ...request });
		const { ending } = run;
		const readable = this.readable(agent, run.taint);
		// From what was known before it ran, so two withheld runs can't differ by how far they got.
		const withheld = async (): Promise<Delivery> => {
			const schema = invokable.shape ? invokable.shape.schema : run.schema;
			return { kind: 'withheld', schema, instead: await this.readableInstead(agent, agent.name, name) };
		};

		if (ending.kind === 'failed') {
			if (readable) {
				this.absorb(agent, run.taint);
				return { kind: 'failed', error: ending.error };
			}
			this.ui.log(agent.name, `${title} failed`, errorText(ending.error));
			return withheld();
		}
		if (ending.kind === 'timed-out' && run.values.length === 0) {
			if (readable) {
				return { kind: 'nothing-arrived', afterMs: run.limit };
			}
			this.ui.log(agent.name, `${title} gave nothing within ${run.limit / 1000} s`);
			return withheld();
		}
		if (run.gives === 'none') {
			// Nothing to read, but that it finished is derived from whatever it read on the way.
			if (!readable) {
				return withheld();
			}
			this.absorb(agent, run.taint);
			return { kind: 'done' };
		}

		const output = run.values.length === 1 ? run.values[0] : run.values;
		if (!(await this.mayRead(agent, output, run.taint, title))) {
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
	collect(request: CollectRequest): Promise<CollectResult> {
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

			const opened = this.resolve(request.who, request.owner, request.name).open(request.input, {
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
}

/** A run that failed before it started never says what it gives. */
const NEVER_STARTED = new Promise<Shape>(() => { });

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

