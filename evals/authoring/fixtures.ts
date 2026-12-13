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
    const recordedRun: Run =
      cap.invokable.type === 'stream'
        ? async function* (input, opts) {
            calls.push({ name, input });
            yield* run(input, opts) as AsyncIterable<unknown>;
          }
        : async (input, opts) => {
            calls.push({ name, input });
            return run(input, opts);
          };
    recorded.set(name, { ...cap, invokable: { ...cap.invokable, run: recordedRun } as Capability['invokable'] });
  }
  return recorded;
}
