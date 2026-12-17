import type { Principal } from '../policy/principal.ts';
import { Labels } from '../policy/labels.ts';

/**
 * What one run holds. A sink makes it when it opens something, and the gate adds
 * to it. Kept in two parts, so an agent isn't asked again about what it held already.
 */
export class Run {
	private added = Labels.none;

	private constructor(
		/** What whoever started it held then. The run keeps it if they forget, and nothing they read later is added. */
		readonly startedWith: Labels,
	) { }

	static startedBy(who: Principal): Run {
		return new Run(who.holds);
	}

	/** What it has read since it started. */
	get read(): Labels {
		return this.added;
	}

	/** Everything it holds, which its calls are judged by. */
	get holds(): Labels {
		return this.startedWith.plus(this.added);
	}

	add(labels: Labels) {
		this.added = this.added.plus(labels);
	}
}
