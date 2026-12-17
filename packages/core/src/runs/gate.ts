import type { Observable } from 'rxjs';
import type { Agent } from '../agents/agents.ts';
import type { Principal } from '../policy/principal.ts';
import { Labels } from '../policy/labels.ts';
import type { Bundle, Kept, Programs } from '../programs/programs.ts';
import { runInSandbox, type Shape } from '../programs/sandbox/quickjs.ts';
import { NOTIFY } from '../capability/built-ins.ts';
import { notifyWith } from '../capability/built-in/notify.ts';
import { joinSchemas, type CatalogueEntry } from '../capability/catalogue.ts';
import type { Capability } from '../capability/define.ts';
import { invoke } from '../capability/invoke.ts';
import { capabilityRefText, parseCapabilityRef, parseTarget } from '../capability/target.ts';
import { capabilityReceiver } from './capability-receiver.ts';
import { askerFor, type Invoker } from './invoker.ts';
import { Notifier } from './notifier.ts';
import { handOver } from './receiver.ts';
import type { Run } from './run.ts';
import { SharedRuns } from './shared.ts';
import { signalsOf, type Signal } from './signal.ts';
import { fromLater, fromRun, project, type ProjectionErrors } from './streams.ts';
import type { GateUi } from './ui.ts';

/** Which program or capability to run, and for whom. */
export type RunTarget = {
	/** What starts it, and is judged for it. */
	who: Invoker;
	/** Whose home a program is in. A capability needs none. */
	owner?: Agent | undefined;
	/** A program name, or "caps/<group>/<name>". */
	name: string;
	input?: unknown;
};

/** A capability or a program, resolved for one principal. A sink opens either the same way. */
export type Invokable = {
	/** Known before it opens. Absent for a program whose types don't say what it gives. */
	shape?: Shape;
	/** `run`: whose reach and rules apply, what its calls are judged by, and what its reads are added to. */
	open(input: unknown, run: Run): Opened;
};

export type Opened = {
	/** Subscribing starts the run, and unsubscribing ends it. */
	signals: Observable<Signal>;
	/** Resolves once the run has started. One that fails before then never says. */
	started: Promise<Shape>;
};

/** As the gate works with it, before it says what its values are labelled. */
type Resolved = {
	shape?: Shape;
	open(input: unknown, run: Run): { values: Observable<unknown>; started: Promise<Shape> };
};

/** One call to a capability. */
type Call = {
	run: Run;
	/** Who a notification is from. For a program it is the agent that wrote it, even when the user runs it. */
	sender: string;
	/** "<group>/<name>[#<projection>]" */
	target: string;
	input: unknown;
};

/** Every capability call goes through here, whether a sink made it or a program did. */
export class Gate {
	/** Runs that change nothing, shared by everyone reading the same input. */
	readonly shared = new SharedRuns();
	private readonly notifier: Notifier;

	constructor(
		readonly caps: ReadonlyMap<string, CatalogueEntry>,
		readonly ui: GateUi,
	) {
		this.notifier = new Notifier(ui);
	}

	/** What a principal can reach. */
	capsFor(who: Principal): CatalogueEntry[] {
		return [...this.caps.values()].filter((cap) => who.reaches(cap));
	}

	private find(who: Principal, capName: string): CatalogueEntry | undefined {
		return this.capsFor(who).find((cap) => cap.name === capName);
	}

	/**
	 * "caps/<group>/<name>[#<projection>]" is a capability; anything else is one
	 * of `owner`'s programs. `who` is only whose reach says what is known before
	 * it opens: what opens it is judged as the run it is given. Never throws: what is missing or refused fails when
	 * opened, where sinks already handle a failed run.
	 */
	resolve(who: Principal, owner: Agent | undefined, name: string): Invokable {
		return this.labelled(this.sourceOf(who, owner, name));
	}

	/** The same, for something kept as it was. A program is one of `owner`'s. */
	resolveKept(who: Principal, owner: Agent, kept: Kept): Invokable {
		if (kept.kind === 'capability') {
			return this.resolve(who, owner, kept.name);
		}
		return this.labelled(this.programSource(owner, kept.name, kept.shape, async () => kept.bundle));
	}

	private labelled(source: Resolved): Invokable {
		return {
			...(source.shape ? { shape: source.shape } : {}),
			open: (input, run) => {
				const { values, started } = source.open(input, run);
				return { signals: signalsOf(values, run), started };
			},
		};
	}

	private sourceOf(who: Principal, owner: Agent | undefined, name: string): Resolved {
		const target = parseTarget(name);
		if (target.kind === 'capability') {
			return this.capabilitySource(who, capabilityRefText(target));
		}
		if (!owner) {
			const refused = () => failing(`"${name}" is a program, and no agent's home was given to find it in.`);
			return { open: () => ({ values: fromRun(refused), started: NEVER_STARTED }) };
		}
		const { programs } = owner;
		return this.programSource(owner, target.name, programs.shapeOf(target.name), () => savedBundle(programs, target.name));
	}

	private capabilitySource(who: Principal, target: string): Resolved {
		const { cap: capName, projection } = parseCapabilityRef(target);
		const cap = this.find(who, capName);
		const open = (input: unknown, run: Run) => this.openCapability({ run, sender: run.sender, target, input });
		if (!cap) {
			return { open: (input, run) => ({ values: open(input, run), started: NEVER_STARTED }) };
		}
		const shape: Shape = { gives: cap.gives, schema: schemaOf(cap, projection) };
		return { shape, open: (input, run) => ({ values: open(input, run), started: Promise.resolve(shape) }) };
	}

	private programSource(owner: Agent, name: string, known: Shape | undefined, bundle: () => Promise<Bundle>): Resolved {
		return {
			...(known ? { shape: known } : {}),
			open: (input, run) => {
				let started!: (shape: Shape) => void;
				const shape = new Promise<Shape>((resolve) => (started = resolve));
				const values = fromRun((signal) => this.runProgram(run, owner, name, bundle, input, signal, started));
				return { values, started: shape };
			},
		};
	}

	/** Runs a program in the sandbox. The capabilities it calls come back through `openCapability`. */
	private async *runProgram(
		run: Run,
		owner: Agent,
		name: string,
		load: () => Promise<Bundle>,
		input: unknown,
		signal: AbortSignal,
		started: (shape: Shape) => void,
	): AsyncGenerator<unknown> {
		const log = (text: string) => {
			this.ui.log(run.name, `~/${name}.ts: ${text.slice(0, 500)}`);
		};
		const bundle = await load();
		// What the run started with is judged anyway, and needs no second question to read.
		if (!run.startedWith.covers(bundle.labels)) {
			run.add(bundle.labels);
		}
		// Only now: the error can quote the programs it was built from.
		if (!bundle.ok) {
			throw new Error(bundle.error);
		}
		const imported = new Set(bundle.capabilities);
		const open = (target: string, capInput: unknown) => {
			// What the user was told it can call is what it imports.
			if (!imported.has(parseCapabilityRef(target).cap)) {
				throw new Error(`~/${name}.ts doesn't import caps/${target}.`);
			}
			return this.openCapability({ run, sender: owner.name, target, input: capInput });
		};
		const host = { open, log, started };
		yield* runInSandbox(bundle.script, input, host, signal);
	}

	private openCapability(call: Call): Observable<unknown> {
		return fromLater((signal) => this.admit(call, signal));
	}

	/** The checks, in order. Resolves with the values once the call may start; rejects to refuse it. */
	private async admit(call: Call, signal: AbortSignal): Promise<Observable<unknown>> {
		const { run, target, input } = call;
		const ref = parseCapabilityRef(target);
		const cap = this.find(run, ref.cap);
		if (!cap) {
			throw new Error(`"caps/${ref.cap}" isn't available to ${run.name}.`);
		}
		const projection = ref.projection === undefined ? undefined : cap.capability.projections[ref.projection];
		const projectionInfo = ref.projection === undefined ? undefined : cap.projections[ref.projection];
		if (ref.projection !== undefined && (!projection || !projectionInfo)) {
			throw new Error(`"caps/${ref.cap}" has no projection "${ref.projection}".`);
		}

		const start = () => {
			if (cap.name === NOTIFY) {
				// Nothing comes back, so the run has read nothing more.
				return this.notify(call);
			}
			const values = this.shared.open(cap, input);
			// A projection is labelled as itself, not as its capability.
			run.add(Labels.ofRead(cap, ref));
			if (!projection || !projectionInfo) {
				return values;
			}
			const declassifies = cap.capability.sensitive && !projectionInfo.sensitive;
			return project(values, projection, declassifies ? this.hiddenErrors(run, target) : { kind: 'shown' });
		};
		// The input can depend on anything the run holds.
		const handed = await handOver(input, run.holds, capabilityReceiver(this.caps, { who: run, cap, start }), askerFor(run, this.ui, signal));
		if (handed.kind === 'refused') {
			throw new Error(handed.reason);
		}
		return handed.result;
	}

	private notify({ sender, input }: Call): Observable<unknown> {
		const notify = notifyWith((notification) => this.notifier.send(sender, notification));
		return fromRun((signal) => invoke(notify as unknown as Capability, input, signal));
	}

	/** A projection may be readable where its capability isn't, so only the user sees why it failed. */
	private hiddenErrors(who: Principal, target: string): ProjectionErrors {
		return {
			kind: 'hidden',
			replacement: () => new Error(`caps/${target} failed. Its error may hold private data, so only the user sees it.`),
			report: (error) => this.ui.log(who.name, `caps/${target} failed: ${error instanceof Error ? error.message : String(error)}`),
		};
	}
}

/** A program as it is saved now. */
async function savedBundle(programs: Programs, name: string): Promise<Bundle> {
	const source = await programs.read(name);
	if (source === undefined) {
		throw new Error(`There is no program "${name}". Write it with write_program first.`);
	}
	if (programs.isBroken(name)) {
		throw new Error(`~/${name}.ts has type errors. Fix them with write_program before running it.`);
	}
	return programs.bundle(name);
}

/** The schemas of a capability, or of one projection of it. */
function schemaOf(cap: CatalogueEntry, projectionName: string | undefined): string {
	const projection = projectionName === undefined ? undefined : cap.projections[projectionName];
	if (!projection) {
		return cap.schemaSource;
	}
	return joinSchemas({ ...cap.schemas, output: projection.output });
}

const NEVER_STARTED = new Promise<Shape>(() => { });

async function* failing(message: string): AsyncGenerator<never> {
	throw new Error(message);
}
