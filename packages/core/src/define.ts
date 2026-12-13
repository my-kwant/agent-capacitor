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

/**
 * A unit of execution: input and output schemas and code that runs. `run`
 * receives parsed input and gives values the runtime parses with `output`.
 */
export type Invokable<I extends Schema = Schema, O extends Schema = Schema> = Common<I, O> &
  (
    | { type: 'request'; run: RequestRun<I, O> }
    | { type: 'stream'; run: StreamRun<I, O> }
    | { type: 'event'; run: EventRun<I, O> }
  );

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

// Each factory has two forms. Without `output`, a program's output type is
// whatever its `run` gives, inferred from its code; nothing is parsed. With
// `output`, values are parsed with it. Capabilities must use the second.

type NoOutput = { output?: undefined };
type RequestRun<I extends Schema, R> = (input: z.output<I>, opts: RunOptions) => Promise<R>;
type StreamRun<I extends Schema, R> = (input: z.output<I>, opts: RunOptions) => AsyncIterable<R>;
type EventRun<I extends Schema, R> = (input: z.output<I>, opts: RunOptions & { emit: (value: R) => void }) => Promise<Teardown>;

export function request<R, I extends Schema = z.ZodUndefined>(
  config: Config<I, never, RequestRun<I, R>> & NoOutput,
): Invokable<I, z.ZodType<R>> & { type: 'request' };
export function request<O extends Schema, I extends Schema = z.ZodUndefined>(
  config: Config<I, O, RequestRun<I, z.input<O>>> & { output: O },
): Invokable<I, O> & { type: 'request' };
export function request(config: Config<Schema, Schema, any>): Invokable {
  return { ...common(config), type: 'request', run: config.run };
}

export function stream<R, I extends Schema = z.ZodUndefined>(
  config: Config<I, never, StreamRun<I, R>> & NoOutput,
): Invokable<I, z.ZodType<R>> & { type: 'stream' };
export function stream<O extends Schema, I extends Schema = z.ZodUndefined>(
  config: Config<I, O, StreamRun<I, z.input<O>>> & { output: O },
): Invokable<I, O> & { type: 'stream' };
export function stream(config: Config<Schema, Schema, any>): Invokable {
  return { ...common(config), type: 'stream', run: config.run };
}

export function event<O extends Schema, I extends Schema = z.ZodUndefined>(
  config: Config<I, O, EventRun<I, z.input<O>>> & { output: O },
): Invokable<I, O> & { type: 'event' };
export function event<R = unknown, I extends Schema = z.ZodUndefined>(
  config: Config<I, never, EventRun<I, R>> & NoOutput,
): Invokable<I, z.ZodType<R>> & { type: 'event' };
export function event(config: Config<Schema, Schema, any>): Invokable {
  return { ...common(config), type: 'event', run: config.run };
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
 * What a capability or program gives: per value for a stream. A program
 * that is a plain function gives what it returns, or what it yields.
 */
export type OutputOf<T> = T extends { output: infer O extends Schema }
  ? z.output<O>
  : T extends (...args: any[]) => AsyncIterable<infer R>
    ? R
    : T extends (...args: any[]) => infer R
      ? Awaited<R>
      : never;

/**
 * A capability as a program calls it: a request is an async function, and a
 * stream or event gives values to `for await`. Its schemas stay on it for
 * reuse (`quote.output`, `z.array(quote.output)`). Every call goes through
 * the host, which checks policy and records what the program touched.
 */
export type CapFn<T extends Callable> = (T extends { type: 'request' }
  ? (...input: Args<T>) => Promise<OutputOf<T>>
  : (...input: Args<T>) => AsyncGenerator<OutputOf<T>, void, undefined>) & { input: T['input']; output: T['output'] };

// Declared here for types; programs get the implementations from sandbox/runtime.ts.

/** Waits `ms` milliseconds (at most 60 s). There is no setTimeout. */
export declare function sleep(ms: number): Promise<void>;

/** Runs an invokable and gives its first value. Kept for programs written with request(); capabilities can now be called directly. */
export declare function call<T extends Callable>(invokable: T, ...input: Args<T>): Promise<OutputOf<T>>;

/** Runs an invokable and gives every value as it arrives. */
export declare function values<T extends Callable>(invokable: T, ...input: Args<T>): AsyncIterable<OutputOf<T>>;
