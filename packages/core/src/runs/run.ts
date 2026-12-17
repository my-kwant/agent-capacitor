import type { CatalogueEntry } from '../capability/catalogue.ts';
import { Labels } from '../policy/labels.ts';
import type { Action, Rule } from '../policy/rule.ts';
import type { Invoker } from './invoker.ts';
import type { Approval, GateUi, Hold } from './ui.ts';

const withoutHolding: Hold = (waiting) => waiting;

/**
 * One run, as the invoker of what it calls. It has the reach and rules of
 * whoever started it, and passes questions on to them. What it holds is its own:
 * the gate adds what it reads, in a part of its own, so an agent isn't asked
 * again about what it held already.
 */
export class Run implements Invoker {
	private added = Labels.none;
	private all: Labels;

	private constructor(
		private readonly starter: Invoker,
		/** What its starter held then. The run keeps it if they forget, and nothing they read later is added. */
		readonly startedWith: Labels,
		private readonly hold: Hold,
	) {
		this.all = startedWith;
	}

	/** `hold` wraps every wait for an answer. */
	static startedBy(starter: Invoker, hold: Hold = withoutHolding): Run {
		return new Run(starter, starter.holds, hold);
	}

	get name(): string {
		return this.starter.name;
	}

	get sender(): string {
		return this.starter.sender;
	}

	get rules(): Invoker['rules'] {
		return this.starter.rules;
	}

	get grants(): Invoker['grants'] {
		return this.starter.grants;
	}

	/** What it has read since it started. */
	get read(): Labels {
		return this.added;
	}

	/** Everything it holds, which its calls are judged by. */
	get holds(): Labels {
		return this.all;
	}

	reaches(cap: CatalogueEntry): boolean {
		return this.starter.reaches(cap);
	}

	ruleFor(subjectName: string, action: Action): Rule {
		return this.starter.ruleFor(subjectName, action);
	}

	escalate(question: Approval, user: Pick<GateUi, 'ask' | 'askLater'>, signal?: AbortSignal): Promise<string> {
		return this.hold(this.starter.escalate(question, user, signal));
	}

	add(labels: Labels) {
		this.added = this.added.plus(labels);
		this.all = this.all.plus(labels);
	}
}
