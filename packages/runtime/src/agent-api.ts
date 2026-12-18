import { PROGRAM_NAME, Run, askTheUser, declassify, deliver, targetLabel, type Agent, type AttachRequest, type AttachResult, type AttachedInfo, type CheckResult, type Declassified, type DeclassifyRequest, type Delivery, type Gate, type Invoker, type Observable, type Signal, type Triggers } from '@ajit/core';
import { listCapabilities, type CapabilityListing } from './listing.ts';
import { DEFAULT_VIEWS, compileView, viewImports, type ViewSetup } from './view-compile.ts';

// What an agent may ask of a-jit, whatever asks it: a model's loop here, or a
// harness somewhere else. Each operation is for one agent, which whoever
// calls can't choose: `agentOperations` is made for it.

/** Why an operation wasn't tried, or what went wrong before it gave anything. */
export type Refused = { kind: 'refused'; reason: string };

export type ViewRequest = {
	/** What feeds it: a program's name, or a capability as "caps/<group>/<name>". */
	program: string;
	input?: unknown;
	/** Left out, it is the feed's name. */
	title?: string;
	/** TSX with a default-exported component. */
	source: string;
};

/** A view that is showing, or the type or build errors that stopped it. */
export type Shown = { ok: true; id: string } | { ok: false; errors: string };

/** One of the agent's own, as it may know it. */
export type Attached = Pick<AttachedInfo, 'id' | 'trigger' | 'program' | 'keep'>;

export type Detached =
	| { kind: 'detached' }
	/** No id was given. */
	| { kind: 'listed'; attached: Attached[] }
	| { kind: 'unknown'; id: string; attached: Attached[] };

export interface AgentApi {
	/** Every capability the agent reaches, with how to call it and what the user's rules stop it doing. */
	capabilities(): CapabilityListing[];
	/** Runs a capability or one of the agent's programs, and gives back as much as its read rule allows. */
	run(target: string, input?: unknown): Promise<Delivery | Refused>;
	/** Saves a program in the agent's home and typechecks it. */
	writeProgram(name: string, source: string): Promise<CheckResult | Refused>;
	/** Shows the user a live view. Nothing it shows comes back. */
	showView(view: ViewRequest): Promise<Shown | Refused>;
	/** Asks the user to let the agent read what its own program makes of a private capability's output. */
	declassify(request: DeclassifyRequest): Promise<Declassified>;
	/** Keeps a program going after the conversation. The user approves it first. */
	attach(request: AttachRequest): Promise<AttachResult | Refused>;
	/** Stops something the agent attached. With no id, lists what it has attached. */
	detach(id?: string): Detached | Refused;
}

/** What an agent is offered only where it can be used. */
export type Extra = 'triggers' | 'declassify';

/** One agent's operations, with what a binding needs to offer them as tools. */
export interface AgentOperations extends AgentApi {
	readonly agent: Agent;
	/** What its views are built with. */
	readonly views: ViewSetup;
	/** Worked out when read: a rule the user set meanwhile counts. */
	readonly extras: readonly Extra[];
}

/** Opens what a view calls: a capability as "caps/<group>/<name>", with its input. */
export type ViewCall = (name: string, input: unknown) => Observable<Signal>;

/** Where a view shows up for the user. */
export type ViewPort = {
	/** Shows a view fed by `signals`. It subscribes, which starts the run, and unsubscribes when the view is stopped. */
	startView(who: string, title: string, html: string, signals: Observable<Signal>, call: ViewCall): string;
};

/** How an agent's operations run, where that differs from the defaults. */
export type AgentSettings = {
	/** What views are built with. */
	views?: ViewSetup;
	/** Where the agent's programs are attached. Left out, nothing can be. */
	triggers?: Triggers;
	/** Whether it may ask to read what its own program makes of private data. Absent unless set. */
	declassify?: 'offered' | 'absent';
};

/** A program's name, or a capability as "caps/<group>/<name>". */
const TARGET = /^(caps\/[\w-]+\/[\w-]+|[a-z][a-z0-9-]{0,40})$/;

/**
 * How long a run may take. Something that gives one value is waited for, up
 * to a minute (the most `sleep` allows), since its answer may take time, such
 * as averaging the next five readings. A stream is sampled: what arrives in
 * the first seconds.
 */
const LIMIT = { one: 60_000, many: 4_000 };

const NOTHING_ATTACHES: Refused = { kind: 'refused', reason: 'Nothing can be attached here.' };

function refused(reason: string): Refused {
	return { kind: 'refused', reason };
}

function errorMessage(err: unknown): string {
	if (err instanceof Error) {
		return err.message;
	}
	return String(err);
}

/** The operations for `agent`. `views`: where the views it shows go. */
export function agentOperations(gate: Gate, views: ViewPort, agent: Agent, settings: AgentSettings = {}): AgentOperations {
	return new Operations(gate, views, agent, settings);
}

class Operations implements AgentOperations {
	readonly views: ViewSetup;
	private readonly triggers: Triggers | undefined;
	private readonly declassifying: 'offered' | 'absent';

	constructor(
		private readonly gate: Gate,
		private readonly port: ViewPort,
		readonly agent: Agent,
		{ views = DEFAULT_VIEWS, triggers, declassify: declassifying = 'absent' }: AgentSettings,
	) {
		this.views = views;
		this.triggers = triggers;
		this.declassifying = declassifying;
	}

	get extras(): Extra[] {
		const extras: Extra[] = [];
		if (this.declassifying === 'offered' && hasSomethingToReduce(this.agent)) {
			extras.push('declassify');
		}
		if (this.triggers) {
			extras.push('triggers');
		}
		return extras;
	}

	capabilities(): CapabilityListing[] {
		return listCapabilities(this.agent);
	}

	run(target: string, input?: unknown): Promise<Delivery | Refused> {
		return this.guarded('run_program', async () => {
			if (!TARGET.test(target)) {
				return refused('Invalid name: give a program name or "caps/<group>/<name>".');
			}
			this.note(`running ${targetLabel(target)}`);
			const delivery = await deliver(this.gate, this.agent, { name: target, input, maxValues: 10, limit: LIMIT });
			if (delivery.kind === 'failed') {
				this.note('run_program failed', errorMessage(delivery.error));
			}
			return delivery;
		});
	}

	writeProgram(name: string, source: string): Promise<CheckResult | Refused> {
		return this.guarded('write_program', async () => {
			if (!PROGRAM_NAME.test(name)) {
				return refused('Invalid name: use lowercase letters, digits and "-".');
			}
			const result = await this.agent.programs.save(name, source);
			if (result.ok) {
				this.note(`wrote ~/${name}.ts`, source);
			} else {
				this.note(`~/${name}.ts has type errors`, result.errors);
			}
			return result;
		});
	}

	showView({ program, input, title = program, source: viewSource }: ViewRequest): Promise<Shown | Refused> {
		return this.guarded('show_view', async () => {
			const { gate, agent, views } = this;
			if (!TARGET.test(program)) {
				return refused('Invalid program: give a program name or "caps/<group>/<name>".');
			}
			// Resolved for this agent: the view opens it without knowing whether it is a capability or a program.
			const feed = gate.resolve(agent, agent, program);
			if (feed.shape?.gives === 'none') {
				return refused(`${program} gives nothing, so a view has nothing to show. Run it with run_program.`);
			}

			const checked = await agent.programs.checkView(program, viewSource, viewImports(views));
			if (!checked.ok) {
				this.note('view has type errors', checked.errors);
				return checked;
			}
			const compiled = await compileView(viewSource, views, (capName) => gate.caps.get(capName)?.gives);
			if (!compiled.ok) {
				this.note('view failed to compile', compiled.errors);
				return compiled;
			}

			// One run for the view: its program and its own calls add to the same labels, and nothing it shows comes back here.
			// Made after the check, which adds the labels of the view's program to the agent's.
			const view = viewInvoker(agent, title);
			const run = Run.startedBy(view);
			const { signals } = feed.open(input, run);
			const call: ViewCall = (name, callInput) => gate.resolve(view, undefined, name).open(callInput, run).signals;
			const id = this.port.startView(agent.name, title, compiled.html, signals, call);
			return { ok: true, id };
		});
	}

	async declassify({ source, program, input }: DeclassifyRequest): Promise<Declassified> {
		if (this.declassifying !== 'offered') {
			return refused('Nothing can be asked for this way here.');
		}
		try {
			this.note(`reducing ${source} with ${targetLabel(program)}`);
			const result = await declassify(this.gate, this.agent, { source, program, input, limit: LIMIT });
			if (result.kind === 'refused') {
				this.note(`${targetLabel(program)} was not used`, result.reason);
			}
			return result;
		} catch (err) {
			return this.failed('declassify', err);
		}
	}

	attach(request: AttachRequest): Promise<AttachResult | Refused> {
		return this.guarded('attach', async () => {
			const { triggers } = this;
			if (!triggers) {
				return NOTHING_ATTACHES;
			}
			const { trigger, program, input } = request;
			for (const name of [trigger, program]) {
				if (!TARGET.test(name)) {
					return refused(`Invalid name "${name}": give a program name or "caps/<group>/<name>".`);
				}
			}
			// Whatever a binding passed: it comes from the agent.
			const keep: unknown = request.keep ?? 'none';
			if (keep !== 'none' && keep !== 'all') {
				return refused('Invalid keep: use "none" or "all".');
			}
			const attached = await triggers.attach(this.agent, { trigger, program, keep, input });
			if (attached.ok) {
				this.note(`attached ${targetLabel(program)} to ${targetLabel(trigger)} as ${attached.id}`);
			} else {
				this.note(`${targetLabel(program)} was not attached to ${targetLabel(trigger)}`, attached.error);
			}
			return attached;
		});
	}

	detach(id?: string): Detached | Refused {
		const { triggers, agent } = this;
		if (!triggers) {
			return NOTHING_ATTACHES;
		}
		try {
			const attached = () => triggers.knownTo(agent).map(({ id: each, trigger, program, keep }) => ({ id: each, trigger, program, keep }));
			if (id === undefined) {
				return { kind: 'listed', attached: attached() };
			}
			if (!triggers.detach(id, agent)) {
				return { kind: 'unknown', id, attached: attached() };
			}
			this.note(`detached ${id}`);
			return { kind: 'detached' };
		} catch (err) {
			return this.failed('detach', err);
		}
	}

	/** A note beside the agent's lines, which the agent never sees. */
	private note(text: string, detail?: string) {
		this.gate.ui.log(this.agent.name, text, detail);
	}

	/** Something went wrong that the operation didn't expect: the user is told, and the agent gets the message. */
	private failed(operation: string, err: unknown): Refused {
		const reason = errorMessage(err);
		this.note(`${operation} failed`, reason);
		return refused(reason);
	}

	private async guarded<Result>(operation: string, work: () => Promise<Result>): Promise<Result | Refused> {
		try {
			return await work();
		} catch (err) {
			return this.failed(operation, err);
		}
	}
}

/** Offered where it can't help, the tool is tried first and wastes the turn. */
function hasSomethingToReduce(agent: Agent): boolean {
	return agent.capabilities().some((cap) => cap.capability.sensitive && cap.gives === 'one' && agent.ruleFor(cap.name, 'read') === 'ask');
}

/**
 * Who a view's calls are for: its agent's reach and rules. The agent may have
 * written anything it held into the view, so the view starts out holding that.
 */
function viewInvoker(agent: Agent, title: string): Invoker {
	const shortTitle = title.replace(/\s+/g, ' ').trim().slice(0, 40);
	return {
		name: `${agent.name}'s view "${shortTitle}"`,
		sender: agent.name,
		reaches: (cap) => agent.reaches(cap),
		ruleFor: (subjectName, action) => agent.ruleFor(subjectName, action),
		holds: agent.conversation.holds,
		grants: [],
		// No "always": a script in the view could press the button from then on.
		rules: undefined,
		escalate: askTheUser,
	};
}
