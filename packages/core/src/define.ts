import type { z } from 'zod';

// One contract for capabilities and programs. Capabilities import this file;
// programs import it as "a-jit", and inside the sandbox get a copy with the
// same shape (sandbox/runtime.ts).

export type Effect = 'none' | 'mutating' | 'destructive';
type Schema = z.ZodType;

/**
 * Given to every run. When `signal` aborts, the run is over: release
 * everything (timers, sockets, listeners). The runtime aborts it when the
 * last reader leaves or a time limit passes, and a rejection caused by the
 * abort, such as an AbortError, ends the run quietly.
 */
export type RunOptions = { signal: AbortSignal };

/** How many values a run gives: one, from a promise, or many, from an async iterable. */
export type Gives = 'one' | 'many';

/**
 * `run` for each kind. Input comes first; without an `input` schema it is
 * `undefined`, so write `async () => …` or `(_, { signal })`.
 */
export type RunOne<I extends Schema, O extends Schema> = (input: z.output<I>, opts: RunOptions) => Promise<z.input<O>>;
export type RunMany<I extends Schema, O extends Schema> = (input: z.output<I>, opts: RunOptions) => AsyncIterable<z.input<O>>;
type Run<I extends Schema, O extends Schema, G extends Gives> = G extends 'one' ? RunOne<I, O> : RunMany<I, O>;

/**
 * A capability, as a developer writes it. `gives` says which kind `run` is:
 * `'one'` returns a promise, `'many'` an async iterable (an `async function*`,
 * or Node's `on(emitter, name, { signal })`). The runtime parses input before
 * `run` and each value after it.
 */
export type Definition<I extends Schema, O extends Schema, G extends Gives> = {
  description: string;
  input?: I;
  output: O;
  gives: G;
  run: Run<I, O, G>;
  /** Defaults to "none". Anything else asks before it runs. */
  effect?: Effect;
  /** Its output is private to the user. Defaults to false. */
  sensitive?: boolean;
  /** Its input leaves the local network. Defaults to true, so a forgotten flag fails safe. */
  external?: boolean;
};

/** A definition with its defaults filled in. */
export type Invokable<I extends Schema = Schema, O extends Schema = Schema, G extends Gives = Gives> = Required<Omit<Definition<I, O, G>, 'input'>> & {
  input?: I;
};

/** Anything with a `subscribe`, an RxJS Observable included. Programs may return one; capabilities don't. */
export type Subscribable<T> = {
  subscribe(observer: { next: (value: T) => void; error: (error: unknown) => void; complete: () => void }): { unsubscribe(): void };
};

/** Defines a capability. `request` and `stream` are the usual way to call it. */
export function capability<O extends Schema, G extends Gives, I extends Schema = z.ZodUndefined>(definition: Definition<I, O, G>): Invokable<I, O, G> {
  return { effect: 'none', sensitive: false, external: true, ...definition };
}

/** A capability that gives one value: `run` is an `async` function. */
export function request<O extends Schema, I extends Schema = z.ZodUndefined>(definition: Omit<Definition<I, O, 'one'>, 'gives' | 'run'> & { run: RunOne<I, O> }): Invokable<I, O, 'one'> {
  return capability<O, 'one', I>({ ...definition, gives: 'one' });
}

/** A capability that gives many values: `run` is an `async function*`, or returns an async iterable. */
export function stream<O extends Schema, I extends Schema = z.ZodUndefined>(definition: Omit<Definition<I, O, 'many'>, 'gives' | 'run'> & { run: RunMany<I, O> }): Invokable<I, O, 'many'> {
  return capability<O, 'many', I>({ ...definition, gives: 'many' });
}

// ─── For programs ────────────────────────────────────────────────────────────

type Callable = { input?: Schema; output: Schema; gives?: Gives };
/** Something with no input can be called with nothing, or with `{}`. */
type Args<T> = T extends { input?: infer I extends Schema }
  ? [z.input<I>] extends [undefined]
    ? [input?: Record<string, never>]
    : undefined extends z.input<I>
      ? [input?: z.input<I>]
      : {} extends z.input<I> // every field optional or defaulted
      ? [input?: z.input<I>]
      : [input: z.input<I>]
  : [input?: Record<string, never>];
/**
 * What a capability or program gives, per value when it gives many. A program
 * is a plain function: it gives what it returns, yields, or its Observable
 * emits. One exported as an Observable gives what it emits.
 */
export type OutputOf<T> = T extends { output: infer O extends Schema }
  ? z.output<O>
  : T extends Subscribable<unknown>
    ? Emitted<T>
    : T extends (...args: any[]) => infer R
      ? R extends AsyncIterable<infer V>
        ? V
        : R extends Subscribable<unknown>
          ? Emitted<R>
          : Awaited<R>
      : never;

/**
 * What an Observable emits. RxJS overloads `subscribe`, and inference reads
 * its last, deprecated form, so the value is read from `forEach`.
 */
type Emitted<S> = S extends { forEach(next: (value: infer V) => void, ...rest: any[]): unknown } ? V : S extends Subscribable<infer V> ? V : unknown;

/**
 * A capability as a program calls it: one that gives one value is an async
 * function, and one that gives many gives them to `for await`. Its schemas stay on it for
 * reuse (`quote.output`, `z.array(quote.output)`). Every call goes through
 * the host, which checks policy and records what the program touched.
 */
export type CapFn<T extends Callable> = (T extends { gives: 'many' }
  ? (...input: Args<T>) => AsyncGenerator<OutputOf<T>, void, undefined>
  : (...input: Args<T>) => Promise<OutputOf<T>>) & { input: T['input']; output: T['output'] };

// Declared here for types; programs get the implementations from sandbox/runtime.ts.

/** Waits `ms` milliseconds (at most 60 s). There is no setTimeout. */
export declare function sleep(ms: number): Promise<void>;

/** Runs an invokable and gives its first value. Kept for older programs; capabilities can be called directly. */
export declare function call<T extends Callable>(invokable: T, ...input: Args<T>): Promise<OutputOf<T>>;

/** Runs an invokable and gives every value as it arrives. */
export declare function values<T extends Callable>(invokable: T, ...input: Args<T>): AsyncIterable<OutputOf<T>>;
