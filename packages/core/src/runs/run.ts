import type { Principal } from '../policy/principal.ts';
import { Taint } from '../policy/taint.ts';

/**
 * What one run holds. A sink makes it when it opens something, and the gate adds
 * to it. Kept in two parts, so an agent isn't asked again about what it held already.
 */
export class Run {
	private added = Taint.none;

	private constructor(
		/** What whoever started it held then. The run keeps it if they forget, and nothing they read later is added. */
		readonly startedWith: Taint,
	) { }

	static startedBy(who: Principal): Run {
		return new Run(who.taint);
	}

	/** What it has read since it started. */
	get read(): Taint {
		return this.added;
	}

	/** Everything it holds, which its calls are judged by. */
	get taint(): Taint {
		return this.startedWith.plus(this.added);
	}

	add(taint: Taint) {
		this.added = this.added.plus(taint);
	}
}
