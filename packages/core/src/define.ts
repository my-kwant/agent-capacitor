import type { z } from 'zod';

// One contract for capabilities and programs. Capabilities import this file;
// programs import it as "a-jit", and inside the sandbox get a copy with the
// same shape (sandbox/runtime.ts).

export type Effect = 'none' | 'mutating' | 'destructive';
type Schema = z.ZodType;

export type RunOptions = { signal: AbortSignal };
export type Teardown = () => void | Promise<void>;

type Common<I extends Schema, O extends Schema> = {
  description: string;
  input?: I;
  output: O;
  effect: Effect;
  /** Its output is private to the user. */
  sensitive: boolean;
  /** Its input leaves the local network. */
  external: boolean;
};

/** Anything with a `subscribe`, an RxJS Observable included. */
export type Subscribable<T> = {
  subscribe(observer: { next: (value: T) => void; error: (error: unknown) => void; complete: () => void }): { unsubscribe(): void };
};

/**
 * What `run` may return. A value or a promise of one gives one value; an
 * async iterable (an async generator) or an Observable gives many. Arrays and
 * strings are one value: only those two kinds give many.
 *
 * For a capability, the function says which before it runs (registry.ts): an
 * `async` run gives one value, an `async function*` many, and any other
 * function must return an async iterable or an Observable.
 */
export type Gives<T> = T | Promise<T> | AsyncIterable<T> | Subscribable<T>;

/**
 * What a Subscribable emits. RxJS overloads `subscribe`, and inference reads
 * its last, deprecated form, so the value is read from `forEach` where there
 * is one. Only for something with `subscribe`: arrays have `forEach` too.
 */
type EmittedBy<S> = S extends { forEach(next: (value: infer V) => void, ...rest: any[]): unknown } ? V : S extends Subscribable<infer V> ? V : unknown;

/** One value per item a run gives, or what it resolves to. */
export type ValueOf<R> = R extends AsyncIterable<infer V> ? V : R extends Subscribable<unknown> ? EmittedBy<R> : Awaited<R>;
/** Whether a run giving `R` gives many values. */
export type Many<R> = R extends AsyncIterable<unknown> | Subscribable<unknown> ? true : false;

type Run<I extends Schema, R> = (input: z.output<I>, opts: RunOptions) => R;

/**
 * A unit of execution: input and output schemas and code that runs. `run`
 * receives parsed input; the runtime parses each value it gives with
 * `output`. `R` is what `run` returns, which says whether it gives one value
 * or many.
 */
export type Invokable<I extends Schema = Schema, O extends Schema = Schema, R = unknown> = Common<I, O> & { run: Run<I, R> };

type Config<I extends Schema, O extends Schema, Run> = {
  /** Required of capabilities by the loader; optional for programs. */
  description?: string;
  input?: I;
  /** Required of capabilities by the loader. A program without one gives whatever `run` returns. */
  output?: O;
  effect?: Effect;
  sensitive?: boolean;
  /** Assumed true, so a forgotten flag fails safe. */
  external?: boolean;
  run: Run;
};

/** Stands in for a missing output schema: passes values through. */
const UNCHECKED = { parse: (value: unknown) => value };

const common = <I extends Schema, O extends Schema>(config: Config<I, O, unknown>): Common<I, O> => ({
  ...(config.input ? { input: config.input } : {}),
  description: config.description ?? '',
  output: config.output ?? (UNCHECKED as unknown as O),
  effect: config.effect ?? 'none',
  sensitive: config.sensitive ?? false,
  external: config.external ?? true,
});

type NoOutput = { output?: undefined };

/**
 * A capability, or a program's invokable. Whether it gives one value or many
 * follows from what `run` returns (see `Gives`).
 *
 * Two forms. Without `output`, a program's output type is whatever `run`
 * gives, inferred from its code; nothing is parsed. With `output`, values are
 * parsed with it. Capabilities must use the second.
 */
export function capability<R, I extends Schema = z.ZodUndefined>(
  config: Config<I, never, Run<I, R>> & NoOutput,
): Invokable<I, z.ZodType<ValueOf<R>>, R>;
// With `output`, one form per kind, so what `run` returns is checked against
// the schema and still says which kind it is. NoInfer: only `output` decides
// the schema's type. A literal still needs `as const`, as it did before: the
// arrow is typed before the schema is known. One value last, as the commonest:
// a call that matches no form reports the last form's error.
export function capability<O extends Schema, I extends Schema = z.ZodUndefined>(
  config: Config<I, O, Run<I, AsyncIterable<NoInfer<z.input<O>>> | Subscribable<NoInfer<z.input<O>>>>> & { output: O },
): Invokable<I, O, AsyncIterable<z.input<O>>>;
export function capability<O extends Schema, I extends Schema = z.ZodUndefined>(
  config: Config<I, O, Run<I, Promise<NoInfer<z.input<O>>>>> & { output: O },
): Invokable<I, O, Promise<z.input<O>>>;
export function capability(config: Config<Schema, Schema, any>): Invokable {
  return { ...common(config), run: config.run };
}

/** The same as `capability`, kept for code written before it. */
export const request = capability;
/** The same as `capability`, kept for code written before it. */
export const stream = capability;

type EventRun<I extends Schema, R> = (input: z.output<I>, opts: RunOptions & { emit: (value: R) => void }) => Promise<Teardown>;

/**
 * A run that calls `emit` until stopped, then tears down: kept for code
 * written before `capability`, where returning an Observable does the same.
 */
export function event<O extends Schema, I extends Schema = z.ZodUndefined>(
  config: Config<I, O, EventRun<I, z.input<O>>> & { output: O },
): Invokable<I, O, Subscribable<z.input<O>>>;
export function event<R = unknown, I extends Schema = z.ZodUndefined>(
  config: Config<I, never, EventRun<I, R>> & NoOutput,
): Invokable<I, z.ZodType<R>, Subscribable<R>>;
export function event(config: Config<Schema, Schema, any>): Invokable {
  return { ...common(config), run: fromEmitter(config.run) };
}

/** Turns an emit-and-teardown run into one that returns a Subscribable. */
export function fromEmitter<I, R>(
  run: (input: I, opts: RunOptions & { emit: (value: R) => void }) => Promise<Teardown>,
): (input: I, opts: RunOptions) => Subscribable<R> {
  return (input, opts) => ({
    subscribe(observer) {
      let closed = false;
      let teardown: Teardown | undefined;
      const emit = (value: R) => {
        if (!closed) {
          observer.next(value);
        }
      };
      run(input, { ...opts, emit }).then(
        (givenTeardown) => {
          if (closed) {
            void givenTeardown();
          } else {
            teardown = givenTeardown;
          }
        },
        (error: unknown) => observer.error(error),
      );
      return {
        unsubscribe() {
          if (closed) {
            return;
          }
          closed = true;
          void teardown?.();
        },
      };
    },
  });
}

// ─── For programs ────────────────────────────────────────────────────────────

type Callable = { input?: Schema; output: Schema };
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
 * What a capability or program gives: per value when it gives many. A program
 * that is a plain function gives what it returns, what it yields, or what its
 * Observable emits; one that is an Observable gives what it emits.
 */
export type OutputOf<T> = T extends { output: infer O extends Schema }
  ? z.output<O>
  : T extends Subscribable<unknown>
    ? EmittedBy<T>
    : T extends (...args: any[]) => infer R
      ? ValueOf<R>
      : never;

/**
 * A capability as a program calls it: one that gives one value is an async
 * function, and one that gives many gives them to `for await`. Its schemas stay on it for
 * reuse (`quote.output`, `z.array(quote.output)`). Every call goes through
 * the host, which checks policy and records what the program touched.
 */
export type CapFn<T extends Callable> = ([Many<RunResult<T>>] extends [false]
  ? (...input: Args<T>) => Promise<OutputOf<T>>
  : (...input: Args<T>) => AsyncGenerator<OutputOf<T>, void, undefined>) & { input: T['input']; output: T['output'] };

/** What an invokable's `run` returns. */
type RunResult<T> = T extends { run: (...args: any[]) => infer R } ? R : unknown;

// Declared here for types; programs get the implementations from sandbox/runtime.ts.

/** Waits `ms` milliseconds (at most 60 s). There is no setTimeout. */
export declare function sleep(ms: number): Promise<void>;

/** Runs an invokable and gives its first value. Kept for programs written with request(); capabilities can now be called directly. */
export declare function call<T extends Callable>(invokable: T, ...input: Args<T>): Promise<OutputOf<T>>;

/** Runs an invokable and gives every value as it arrives. */
export declare function values<T extends Callable>(invokable: T, ...input: Args<T>): AsyncIterable<OutputOf<T>>;
