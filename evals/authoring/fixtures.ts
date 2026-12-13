import type { Capability } from '@ajit/core';

// The eval's capabilities (evals/caps) run on fixed data already; this only
// records every call, in order, for the tasks' checks.

export type CallRecord = { name: string; input: unknown };

type Run = (input: unknown, opts: { signal: AbortSignal }) => unknown;

/** The capabilities, each call recorded in `calls`. */
export function withRecording(caps: Map<string, Capability>, calls: CallRecord[]): Map<string, Capability> {
  const recorded = new Map<string, Capability>();
  for (const [name, cap] of caps) {
    const run = cap.invokable.run as Run;
    // Keeps the run's kind, which its gives checks: an async iterable for many, a promise for one.
    const recordedRun: Run = cap.many
      ? (input, opts) => {
          calls.push({ name, input });
          return run(input, opts);
        }
      : async (input, opts) => {
          calls.push({ name, input });
          return run(input, opts);
        };
    recorded.set(name, { ...cap, invokable: { ...cap.invokable, run: recordedRun } as Capability['invokable'] });
  }
  return recorded;
}
