import { ReplaySubject, finalize, share, type Observable } from 'rxjs';
import type { Capability } from '../capability/define.ts';
import { invoke } from '../capability/invoke.ts';
import type { CatalogueEntry } from '../capability/catalogue.ts';
import { fromRun } from './streams.ts';

/**
 * One run per capability and input, shared by everyone reading it. A late
 * reader first gets the latest value. The last to leave stops the run.
 */
export class SharedRuns {
	private readonly runs = new Map<string, Observable<unknown>>();

	/** How many shared runs are going: for tests and benchmarks. */
	get size(): number {
		return this.runs.size;
	}

	open(entry: CatalogueEntry, input: unknown): Observable<unknown> {
		const { name, capability } = entry;
		const key = isShareable(capability) ? keyOf(name, capability, input) : undefined;
		if (key === undefined) {
			return observe(capability, input);
		}
		const running = this.runs.get(key);
		if (running) {
			return running;
		}
		const shared = observe(capability, input).pipe(
			finalize(() => this.runs.delete(key)),
			share({
				connector: () => new ReplaySubject<unknown>(1),
				resetOnError: true,
				resetOnComplete: true,
				resetOnRefCountZero: true,
			}),
		);
		this.runs.set(key, shared);
		return shared;
	}
}

function observe(capability: Capability, input: unknown): Observable<unknown> {
	return fromRun((signal) => invoke(capability, input, signal));
}

/** A restart asked for twice must happen twice, and so must anything done for its own sake. */
function isShareable(capability: Capability): boolean {
	return capability.effect === 'none' && capability.gives !== 'none';
}

/** Keyed by the parsed input, so `{}` and its defaults share a run. Undefined if it doesn't parse: that run fails on its own. */
function keyOf(name: string, capability: Capability, input: unknown): string | undefined {
	if (!capability.input) {
		return name;
	}
	const parsed = capability.input.safeParse(input ?? {});
	if (!parsed.success) {
		return undefined;
	}
	return `${name} ${stableJson(parsed.data)}`;
}

/** JSON with object keys sorted, so equal inputs give equal keys. */
function stableJson(value: unknown): string {
	return JSON.stringify(value, (_key, inner: unknown) => {
		if (inner === null || typeof inner !== 'object' || Array.isArray(inner)) {
			return inner;
		}
		const sorted: Record<string, unknown> = {};
		for (const key of Object.keys(inner).sort()) {
			sorted[key] = (inner as Record<string, unknown>)[key];
		}
		return sorted;
	});
}
