import type { Gives, Invokable, Subscribable } from './define.ts';

// How any invokable runs, on the host and inside the sandbox alike: no RxJS
// here, so the sandbox can bundle it.

/**
 * Whether what `run` returned gives many values: an async iterable does, and
 * so does an Observable, which a program may return. A promise doesn't, nor
 * does an array or a string, though they are iterable. A capability says
 * which in `gives`; a program that is a plain function says it this way.
 */
export function givesMany(result: unknown): boolean {
  return isAsyncIterable(result) || isSubscribable(result);
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return value !== null && value !== undefined && typeof (value as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function';
}

function isSubscribable(value: unknown): value is Subscribable<unknown> {
  return value !== null && typeof value === 'object' && typeof (value as { subscribe?: unknown }).subscribe === 'function';
}

/**
 * Runs any invokable as a stream of parsed values. Parses input before `run`
 * and each value after it. Stops when `signal` aborts; a run that then fails,
 * as `on(…, { signal })` and `fetch(…, { signal })` do with an AbortError,
 * has ended, not failed.
 *
 * `onKind` hears whether it gives many values as soon as `run` returns, before
 * any value: that is during the first `next()`, before its first await. If
 * the invokable says what it `gives` and `run` returns the other kind, the
 * run fails.
 */
export async function* invoke(
  invokable: Invokable,
  raw: unknown,
  signal: AbortSignal,
  onKind?: (many: boolean) => void,
): AsyncGenerator<unknown> {
  const input = invokable.input ? invokable.input.parse(raw ?? {}) : undefined;
  const parse = (value: unknown) => invokable.output.parse(value);
  const result: unknown = invokable.run(input, { signal });
  const many = givesMany(result);
  onKind?.(many);
  checkGives((invokable as { gives?: Gives }).gives, many);

  try {
    if (!many) {
      yield parse(await result);
      return;
    }
    const source = isAsyncIterable(result) ? result : valuesOf(result as unknown as Subscribable<unknown>, signal);
    // Leaving this loop calls the source's return(), which runs its finally.
    for await (const value of source) {
      if (signal.aborted) {
        return;
      }
      yield parse(value);
    }
  } catch (error) {
    if (signal.aborted) {
      return;
    }
    throw error;
  }
}

/** Fails a run whose result is not the kind its `gives` says. */
function checkGives(gives: Gives | undefined, many: boolean): void {
  if (gives === 'many' && !many) {
    throw new Error('gives is "many", so run must return an async iterable, such as an async function*.');
  }
  if (gives === 'one' && many) {
    throw new Error('gives is "one", so run must return a promise: make it an async function.');
  }
}

/**
 * The values of `source` as an async iterable. Leaving the loop or aborting
 * `signal` unsubscribes; an error from `source` is thrown from the loop.
 */
export async function* valuesOf(source: Subscribable<unknown>, signal: AbortSignal): AsyncGenerator<unknown> {
  if (signal.aborted) {
    return;
  }
  type Event = { kind: 'value'; value: unknown } | { kind: 'done' } | { kind: 'failed'; error: unknown };
  const queue: Event[] = [];
  let wake: (() => void) | undefined;
  const push = (event: Event) => {
    queue.push(event);
    wake?.();
  };
  const subscription = source.subscribe({
    next: (value) => push({ kind: 'value', value }),
    complete: () => push({ kind: 'done' }),
    error: (error: unknown) => push({ kind: 'failed', error }),
  });
  // Let go at once, even if whoever reads this never reads again.
  const onAbort = () => {
    subscription.unsubscribe();
    push({ kind: 'done' });
  };
  signal.addEventListener('abort', onAbort, { once: true });

  try {
    while (true) {
      const event = queue.shift();
      if (!event) {
        await new Promise<void>((resolve) => (wake = resolve));
        wake = undefined;
        continue;
      }
      if (event.kind === 'done') {
        return;
      }
      if (event.kind === 'failed') {
        throw event.error;
      }
      yield event.value;
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
    subscription.unsubscribe();
  }
}
