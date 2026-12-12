import type { Invokable } from './define.js';

/**
 * Runs any invokable as a stream of parsed values. Parses input before `run`
 * and each value after it. Stops when `signal` aborts.
 */
export async function* invoke(invokable: Invokable, raw: unknown, signal: AbortSignal): AsyncGenerator<unknown> {
  const input = invokable.input ? invokable.input.parse(raw ?? {}) : undefined;
  const parse = (value: unknown) => invokable.output.parse(value);

  if (invokable.type === 'request') {
    yield parse(await invokable.run(input, { signal }));
    return;
  }

  if (invokable.type === 'stream') {
    for await (const value of invokable.run(input, { signal })) {
      if (signal.aborted) return;
      yield parse(value);
    }
    return;
  }

  const queue: unknown[] = [];
  let wake: (() => void) | undefined;
  const onAbort = () => wake?.();
  signal.addEventListener('abort', onAbort, { once: true });
  const teardown = await invokable.run(input, {
    signal,
    emit: (value) => {
      queue.push(value);
      wake?.();
    },
  });
  try {
    while (!signal.aborted) {
      while (queue.length) yield parse(queue.shift());
      await new Promise<void>((resolve) => (wake = resolve));
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    await teardown();
  }
}
