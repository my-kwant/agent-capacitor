import { declassifierRefText } from '../capability/target.ts';
import { isAllowed, type Declassification } from '../policy/declassify.ts';
import type { Table } from './store.ts';

/** One agent's "always" answers about its own declassifying programs. Only the user's answer adds one. */
export class Declassifications {
	constructor(
		private readonly byAgent: Table<Declassification[]>,
		private readonly agentName: string,
	) { }

	list(): readonly Declassification[] {
		return this.byAgent.get(this.agentName) ?? [];
	}

	allows(wanted: Declassification): boolean {
		return isAllowed(this.list(), wanted);
	}

	/** Drops those for earlier versions of the same program: what they approved is gone. */
	add(added: Declassification) {
		const current = this.list().filter((each) => {
			const isEarlierVersion = each.source === added.source && each.program === added.program && each.version !== added.version;
			return !isEarlierVersion;
		});
		this.byAgent.set(this.agentName, [...current, added]);
	}

	/** `subjectName`: a capability, for every program, or "<group>/<name>#~<program>", for one. */
	forget(subjectName: string) {
		const kept = this.list().filter(({ source, program }) => source !== subjectName && declassifierRefText(source, program) !== subjectName);
		if (kept.length < this.list().length) {
			this.byAgent.set(this.agentName, kept);
		}
	}

	clear() {
		if (this.list().length > 0) {
			this.byAgent.delete(this.agentName);
		}
	}
}
