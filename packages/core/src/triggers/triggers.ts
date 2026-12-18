import { setTimeout as pause } from 'node:timers/promises';
import type { Subscription } from 'rxjs';
import type { Agent } from '../agents/agents.ts';
import { parseTarget, targetLabel } from '../capability/target.ts';
import type { Grant } from '../policy/grants.ts';
import type { Labels } from '../policy/labels.ts';
import { gather } from '../runs/collect.ts';
import type { Gate } from '../runs/gate.ts';
import { askerFor, type Invoker } from '../runs/invoker.ts';
import { handOver } from '../runs/receiver.ts';
import { Run } from '../runs/run.ts';
import type { Signal } from '../runs/signal.ts';
import { SYSTEM, type Approval } from '../runs/ui.ts';
import { labelsOf } from './foresee.ts';
import { ANSWER_WITHIN_MS, patience, type Patience } from './patience.ts';
import { grantText, triggerReceiver, type Attachment } from './trigger-receiver.ts';
import { IDLE, arrived, finished, type Keep, type Turn, type Turns } from './turns.ts';

export type AttachRequest = {
	/** What gives many: a program in the agent's home, or "caps/<group>/<name>". */
	trigger: string;
	input?: unknown;
	/** What each value starts. The same kinds, but not one that gives many. */
	program: string;
	keep?: Keep;
};

export type AttachResult = { ok: true; id: string } | { ok: false; error: string };

/** One of the list, for showing. */
export type AttachedInfo = {
	id: string;
	agent: string;
	trigger: string;
	program: string;
	keep: Keep;
	/** What you allowed it ahead. For the user only. */
	allowed: string[];
	/** Or resting after a run. */
	running: boolean;
	/** Values waiting for their turn. */
	waiting: number;
	/** How many runs it has started. */
	runs: number;
	/** How many values arrived during a run and were not kept. */
	skipped: number;
};

/** Each keeps a sandbox open, so there is a limit. */
const MAX_PER_AGENT = 20;

/** How long one run may take, not counting waits for the user. */
const RUN_LIMIT_MS = 60_000;

/** Between one run and the next. Starting a sandbox can block the server for 30 ms, so a fast trigger would take all its time. */
const REST_MS = 250;

/** What agents have attached: programs that go on without them. They last as long as the process. */
export class Triggers {
	private readonly attached = new Map<string, Attached>();
	private lastId = 0;

	constructor(
		private readonly gate: Gate,
		private readonly answerWithinMs = ANSWER_WITHIN_MS,
	) { }

	list(): AttachedInfo[] {
		return [...this.attached.values()].map((each) => each.info());
	}

	/** What `agent` has attached that its conversation may know of: a name can give away what its author had read. */
	knownTo(agent: Agent): AttachedInfo[] {
		const own = [...this.attached.values()].filter((each) => each.agent === agent);
		return own.filter((each) => agent.conversation.holds.covers(each.labels)).map((each) => each.info());
	}

	/** Checks that the two fit, asks the user, and starts listening. */
	async attach(agent: Agent, request: AttachRequest): Promise<AttachResult> {
		const { gate } = this;
		// What is approved is derived from what it holds now, whatever it reads or forgets meanwhile.
		const { holds } = agent.conversation;
		const refusal = this.refusalOf(agent, request);
		if (refusal !== undefined) {
			return { ok: false, error: refusal };
		}
		const fit = await agent.programs.checkFit(request.trigger, request.program);
		if (!fit.ok) {
			return { ok: false, error: `${request.program} can't take what ${request.trigger} gives:\n${fit.errors}` };
		}
		const trigger = await agent.programs.keep(request.trigger);
		const program = await agent.programs.keep(request.program);
		if (!trigger.ok || !program.ok) {
			return { ok: false, error: 'One of them no longer builds. Save it again first.' };
		}

		const attachment: Attachment = { agent: agent.name, trigger: trigger.kept, program: program.kept, keep: request.keep ?? 'none' };
		if (request.input !== undefined) {
			attachment.input = request.input;
		}
		const receiver = triggerReceiver({
			who: agent,
			caps: gate.caps,
			start: (approved, labels, grants) => this.start(agent, approved, labels, grants),
		});
		const handed = await handOver(attachment, holds, receiver, askerFor(agent.conversation, gate.ui));
		return handed.kind === 'accepted' ? { ok: true, id: handed.result } : { ok: false, error: handed.reason };
	}

	/** Stops it and the run it has going. False if `agent` has no such one; the user can detach any. */
	detach(id: string, agent?: Agent): boolean {
		const found = this.attached.get(id);
		if (!found || (agent && found.agent !== agent)) {
			return false;
		}
		found.stop();
		return true;
	}

	/** Why the two can't be attached, from what is known of them already. */
	private refusalOf(agent: Agent, { trigger, program }: AttachRequest): string | undefined {
		const own = [...this.attached.values()].filter((each) => each.agent === agent);
		if (own.length >= MAX_PER_AGENT) {
			return `You have ${MAX_PER_AGENT} attached, which is the most. Detach one first.`;
		}
		for (const name of [trigger, program]) {
			if (parseTarget(name).kind === 'program' && agent.programs.isBroken(name)) {
				return `~/${name}.ts has type errors. Fix them with write_program first.`;
			}
		}
		const triggerShape = this.gate.resolve(agent, agent, trigger).shape;
		const programShape = this.gate.resolve(agent, agent, program).shape;
		if (!triggerShape) {
			return `There is no "${trigger}", or its types don't say what it gives.`;
		}
		if (!programShape) {
			return `There is no "${program}", or its types don't say what it gives.`;
		}
		if (triggerShape.gives !== 'many') {
			return `${trigger} doesn't give many values. A trigger returns an Observable, and each value it gives starts a run.`;
		}
		if (programShape.gives === 'many') {
			return `${program} gives many values, so a run of it might never end. Put the stream in the trigger.`;
		}
		return undefined;
	}

	private start(agent: Agent, attachment: Attachment, labels: Labels, grants: readonly Grant[]): string {
		this.lastId += 1;
		const id = `t${this.lastId}`;
		const attached = new Attached(this.gate, agent, id, attachment, labels, grants, this.answerWithinMs, () => this.attached.delete(id));
		// Listed first: one that ends at once takes itself off.
		this.attached.set(id, attached);
		attached.listen();
		return id;
	}
}

/** One trigger, listening. A view with no screen: what it holds is fixed when it is attached. */
class Attached {
	private turns: Turns<Signal & { kind: 'value' }> = IDLE;
	private runs = 0;
	private listening: Subscription | undefined;
	private triggerEnded = false;
	private readonly stopped = new AbortController();
	/** One for the trigger and all its runs, so only one question of theirs waits at a time. */
	private readonly patience: Patience;

	constructor(
		private readonly gate: Gate,
		readonly agent: Agent,
		readonly id: string,
		private readonly attachment: Attachment,
		private readonly holds: Labels,
		private readonly grants: readonly Grant[],
		answerWithinMs: number,
		private readonly onEnd: () => void,
	) {
		this.patience = patience(answerWithinMs, (question) => this.tellExpired(question));
	}

	/** Everything it was made from. */
	get labels(): Labels {
		const { trigger, program } = this.attachment;
		return this.holds.plus(labelsOf(trigger)).plus(labelsOf(program));
	}

	info(): AttachedInfo {
		const { trigger, program, keep } = this.attachment;
		const { turns } = this;
		return {
			id: this.id,
			agent: this.agent.name,
			trigger: trigger.name,
			program: program.name,
			keep,
			allowed: this.grants.map(grantText),
			running: turns.kind === 'running',
			waiting: turns.kind === 'running' ? turns.waiting.length : 0,
			runs: this.runs,
			skipped: turns.skipped,
		};
	}

	listen() {
		const { trigger, input } = this.attachment;
		const invoker = this.invokerHolding(this.holds);
		const { signals } = this.gate.resolveKept(invoker, this.agent, trigger).open(input, Run.startedBy(invoker));
		this.listening = signals.subscribe((signal) => {
			switch (signal.kind) {
				case 'value':
					return this.moveTo(arrived(this.turns, signal, this.attachment.keep));
				case 'failed':
					this.tell(`${this.label} failed, so it was detached`, signal.error);
					return this.triggerIsOver();
				case 'done':
					return this.triggerIsOver();
			}
		});
	}

	stop() {
		this.listening?.unsubscribe();
		this.stopped.abort();
		this.onEnd();
	}

	private moveTo({ turns, start }: Turn<Signal & { kind: 'value' }>) {
		this.turns = turns;
		if (start) {
			void this.runWith(start.value);
			return;
		}
		if (this.triggerEnded && turns.kind === 'idle') {
			this.onEnd();
		}
	}

	/** Runs it already has going or waiting still finish. */
	private triggerIsOver() {
		this.triggerEnded = true;
		if (this.turns.kind === 'idle') {
			this.onEnd();
		}
	}

	/** A run of its own, so what one reads doesn't count against the next. It holds what the trigger held when it gave the value. */
	private async runWith({ value, labels }: Signal & { kind: 'value' }) {
		this.runs += 1;
		const { program } = this.attachment;
		const who = this.invokerHolding(labels);
		const invokable = this.gate.resolveKept(who, this.agent, program);
		const { ending } = await gather(invokable, { who, input: value, maxValues: 1, limit: RUN_LIMIT_MS, stop: this.stopped.signal });
		if (ending.kind === 'failed') {
			this.tell(`${targetLabel(program.name)} failed`, ending.error);
		}
		if (ending.kind === 'timed-out') {
			this.tell(`${targetLabel(program.name)} was stopped after ${RUN_LIMIT_MS / 1000} s`);
		}
		await pause(REST_MS);
		if (this.stopped.signal.aborted) {
			return;
		}
		this.moveTo(finished(this.turns));
	}

	private get label(): string {
		return `trigger ${this.id} (${targetLabel(this.attachment.trigger.name)})`;
	}

	/** From the runtime, so it can't be taken for the agent's words. */
	private tellExpired(question: Approval) {
		this.gate.ui.notify(SYSTEM, { title: 'A question expired, so the answer was no', body: question.text });
	}

	/** To the user only: the agent isn't told how its runs go. */
	private tell(text: string, error?: unknown) {
		const detail = error === undefined ? undefined : error instanceof Error ? error.message : String(error);
		this.gate.ui.log(this.agent.name, text, detail);
	}

	/** Acts for the agent, under its rules as they are then. */
	private invokerHolding(holds: Labels): Invoker {
		const { agent } = this;
		return {
			name: `${agent.name}'s trigger "${this.attachment.trigger.name}"`,
			sender: agent.name,
			reaches: (cap) => agent.reaches(cap),
			ruleFor: (subjectName, action) => agent.ruleFor(subjectName, action),
			holds,
			grants: this.grants,
			// No "always": the answer would cover every run from then on.
			rules: undefined,
			escalate: this.patience.ask,
		};
	}
}
