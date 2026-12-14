import type { Observable } from 'rxjs';
import { SharedRuns, fromLater, fromRun, project } from './streams.ts';
import type { Agent } from './agents.ts';
import { hasFloor, isGated, strictest, type Principal } from './policy.ts';
import { merged, recordRead, type Taint } from './taint.ts';
import { subjectOf, type CatalogueEntry } from './registry.ts';
import { capabilityRefText, parseCapabilityRef, parseTarget } from './target.ts';
import { runInSandbox, type Shape } from './sandbox/quickjs.ts';

// The gate: every capability call goes through it, whether a sink opened the
// capability directly or a program called it. It checks who may reach the
// capability, asks the user where a rule says to, and records what the run
// now holds.
//
// It keeps nothing about agents. Whoever asks for a run brings a Principal,
// which answers for itself, and for a program, the agent whose home it is
// in. The gate reaches the user only through GateUi: how that looks is the
// app's business.

export type Choice = { id: string; label: string };

/** A question only the gate and the sinks can raise: approvals and reads. */
export type Approval = {
	text: string;
	choices: Choice[];
	/** What is being sent or changed, shown with the question. */
	detail?: string;
	/** Whether a spoken answer may settle it. Changes and private data leaving the network need a key or a click. */
	voice: boolean;
};

/** How the gate and the sinks reach the user. */
export type GateUi = {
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
export const HEADLESS: GateUi = {
	ask: async () => 'no',
	show: () => { },
	say: () => { },
	log: () => { },
};

/** Wraps a wait on the user, so a run's time limit stops counting meanwhile. */
export type Hold = <T>(waiting: Promise<T>) => Promise<T>;

const withoutHolding: Hold = (waiting) => waiting;

/** Which program or capability to run, and for whom. */
export type RunTarget = {
	/** Who the run is checked against: an agent, or the user. */
	who: Principal;
	/** Whose home a program is in. A capability needs none. */
	owner?: Agent | undefined;
	/** A program name, or "caps/<group>/<name>". */
	name: string;
	input?: unknown;
};

/**
 * What the gate hands a sink: a capability or a program, resolved for one
 * principal, which the sink opens without knowing which it was given. The
 * sinks are in sinks.ts, and a view is one more, in the surface.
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

export class Gate {
	/** Capability runs that change nothing, shared by everyone reading the same input. */
	readonly shared = new SharedRuns();

	constructor(
		readonly caps: ReadonlyMap<string, CatalogueEntry>,
		/** How the user is asked, shown and told. The sinks use it too. */
		readonly ui: GateUi,
	) { }

	/** What a principal can reach. */
	capsFor(who: Principal): CatalogueEntry[] {
		return [...this.caps.values()].filter((cap) => who.reaches(cap));
	}

	/**
	 * Resolves a name to something a sink can open: "caps/<group>/<name>" (or
	 * "caps/<group>/<name>#<projection>") is a capability, anything else one of
	 * `owner`'s programs. Never throws: what is missing or not allowed fails
	 * when opened, where the sink already handles a failed run.
	 */
	resolve(who: Principal, owner: Agent | undefined, name: string): Invokable {
		const target = parseTarget(name);
		if (target.kind === 'capability') {
			return this.capabilityInvokable(who, capabilityRefText(target));
		}
		if (!owner) {
			const refused = () => failing(`"${name}" is a program, and no agent's home was given to find it in.`);
			return { open: () => ({ values: fromRun(refused), started: NEVER_STARTED }) };
		}
		return this.programInvokable(who, owner, target.name);
	}

	/** A capability or one of its projections, run directly, without a program around it. */
	private capabilityInvokable(who: Principal, target: string): Invokable {
		const { cap: capName, projection: projectionName } = parseCapabilityRef(target);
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
	private programInvokable(who: Principal, owner: Agent, name: string): Invokable {
		const recorded = owner.programs.shapeOf(name);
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
		owner: Agent,
		name: string,
		input: unknown,
		run: OpenOptions,
		signal: AbortSignal,
		started: (shape: Shape) => void,
	): AsyncGenerator<unknown> {
		const source = await owner.programs.read(name);
		if (source === undefined) {
			throw new Error(`There is no program "${name}". Write it with write_program first.`);
		}
		if (owner.programs.isBroken(name)) {
			throw new Error(`~/${name}.ts has type errors. Fix them with write_program before running it.`);
		}

		const log = (text: string) => {
			this.ui.log(who.name, `~/${name}.ts: ${text.slice(0, 500)}`);
		};
		const bundle = await owner.programs.bundle(name);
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
		const ref = parseCapabilityRef(target);
		const cap = this.capsFor(who).find((candidate) => candidate.name === ref.cap);
		if (!cap) {
			throw new Error(`"caps/${ref.cap}" isn't available to ${who.name}.`);
		}
		const projection = ref.projection === undefined ? undefined : cap.capability.projections[ref.projection];
		const projectionInfo = ref.projection === undefined ? undefined : cap.projections[ref.projection];
		if (ref.projection !== undefined && (!projection || !projectionInfo)) {
			throw new Error(`"caps/${ref.cap}" has no projection "${ref.projection}".`);
		}
		await this.askBeforeStarting({ who, cap, input: capInput, taint, signal, hold });

		const shared = this.shared.open(cap, capInput);
		// A projection taints as itself, not as its capability.
		recordRead(taint, cap, ref);
		if (!projection || !projectionInfo) {
			return shared;
		}

		const declassifies = cap.capability.sensitive && !projectionInfo.sensitive;
		const errors = declassifies
			? {
				kind: 'hidden' as const,
				replacement: () => new Error(`caps/${target} failed. Its error may hold private data, so only the user sees it.`),
				report: (error: unknown) => this.ui.log(who.name, `caps/${target} failed: ${error instanceof Error ? error.message : String(error)}`),
			}
			: { kind: 'shown' as const };
		return project(shared, projection, errors);
	}

	/** Asks the user where policy says to, before a capability starts. Throws if refused or denied. */
	private async askBeforeStarting(request: { who: Principal; cap: CatalogueEntry; input: unknown; taint: Taint; signal: AbortSignal; hold: Hold }) {
		const { who, cap, input, taint, signal, hold } = request;
		const { effect, external, description } = cap.capability;
		const whoName = who.name;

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
		// What the run holds: its own, and what whoever it is for already held.
		const { labels } = merged(taint, who.holds);
		if (external && labels.has('sensitive')) {
			if (who.ruleFor(cap.name, 'send') === 'deny') {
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

		const subject = subjectOf(this.caps, cap.name)!;
		if (!isGated(subject)) {
			return;
		}
		let rule = who.ruleFor(cap.name, 'change');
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
		// "Always" is offered only where it can be kept, and where it would be followed.
		if (who.rules && !hasFloor(subject) && !steerable) {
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

		if (answer === 'always' && who.rules) {
			who.rules.set(cap.name, 'change', 'allow');
			this.ui.say(`${whoName} may now ${description.toLowerCase()} (${cap.name}) without asking. Undo with: /reset @${whoName} caps/${cap.name}`);
		}
		if (answer === 'no') {
			throw decline(`The user declined: ${description}.`);
		}
	}
}

/** A run that failed before it started never says what it gives. */
const NEVER_STARTED = new Promise<Shape>(() => { });

/** A run that fails as soon as it is started. */
async function* failing(message: string): AsyncGenerator<never> {
	throw new Error(message);
}
