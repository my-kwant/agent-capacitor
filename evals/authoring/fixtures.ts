import type { Capability, CatalogueEntry } from '@ajit/core';

// The eval's capabilities (evals/caps) run on fixed data already; this only
// records every call, in order, for the tasks' checks.

export type CallRecord = { name: string; input: unknown };

type Run = (input: unknown, opts: { signal: AbortSignal }) => unknown;

/** The capabilities, each call recorded in `calls`. */
export function withRecording(caps: Map<string, CatalogueEntry>, calls: CallRecord[]): Map<string, CatalogueEntry> {
	const recorded = new Map<string, CatalogueEntry>();
	for (const [name, cap] of caps) {
		const run = cap.capability.run as Run;
		// Keeps the run's kind, which its gives checks: an async iterable for many, a promise for one or none.
		const recordedRun: Run = cap.gives === 'many'
			? (input, opts) => {
				calls.push({ name, input });
				return run(input, opts);
			}
			: async (input, opts) => {
				calls.push({ name, input });
				return run(input, opts);
			};
		recorded.set(name, { ...cap, capability: { ...cap.capability, run: recordedRun } as Capability });
	}
	return recorded;
}
