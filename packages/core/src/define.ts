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

/**
 * A second view of a capability's output: `transform` turns each value into
 * this projection's own `output`. It runs on the host, over the same run as
 * the capability, so programs never see the values it was made from.
 *
 * `sensitive` defaults to the capability's own. Set it to `false` only when
 * the projection reveals nothing private (a count, whether a balance is
 * negative): an agent that may not read the capability may read it.
 *
 * Writing a projection is the opt-in: it opens the data to the agent's
 * interpretation, not only to presentation for the user. Marking it `false`
 * decides for every input the capability takes, because the agent picks the
 * input: a count over a mail search it words tells whether any mail mentions
 * "biopsy". Declassify only a view that is harmless for any input, or put the
 * projection on a capability with no input.
 */
export type Projection<O extends Schema, R extends Schema = Schema> = {
	description: string;
	output: R;
	transform: (data: z.output<O>) => z.input<R>;
	sensitive?: boolean;
};

/**
 * Projections by name. `P` maps each name to its output schema, so each
 * `transform` is checked against its own `output`, not against any schema.
 */
export type Projections<O extends Schema, P extends Record<string, Schema>> = {
	[K in keyof P]: Projection<O, P[K]>;
};

/** `run` for one kind. With `G` left open, this is either kind. */
type Run<I extends Schema, O extends Schema, G extends Gives> = G extends 'one' ? RunOne<I, O> : RunMany<I, O>;

/**
 * A capability, as a developer writes it. `gives` says which kind `run` is:
 * `'one'` returns a promise, `'many'` an async iterable (an `async function*`,
 * or Node's `on(emitter, name, { signal })`). The runtime parses input before
 * `run` and each value after it.
 */
export type Definition<I extends Schema, O extends Schema, G extends Gives, P extends Record<string, Schema> = {}> = {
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
	/**
	 * Its output is outside text (mail, news, web pages) that could carry
	 * instructions: after an agent reads it, a change asks whatever policy
	 * allows. Defaults to `external`, since what comes back from outside is
	 * usually outside text; set it on a local capability that stores outside
	 * text, or turn it off for one that returns only numbers.
	 */
	untrusted?: boolean;
	/**
	 * "always": every run asks the user first, whatever an agent's policy or
	 * earlier answers say, as a destructive change does. For a capability
	 * whose every use should be seen: unlocking a door, spending money.
	 * Defaults to "policy": the agent's policy decides.
	 */
	approval?: 'policy' | 'always';
	/** Other views of its output, by name. Defaults to none. */
	projections?: Projections<O, P>;
};

/**
 * A definition with its defaults filled in. `G` keeps the kind, so a program
 * that calls it knows to await one value or iterate many.
 */
export type Invokable<
	I extends Schema = Schema,
	O extends Schema = Schema,
	G extends Gives = Gives,
	P extends Record<string, Schema> = Record<string, Schema>,
> = Required<Omit<Definition<I, O, G, P>, 'input'>> & { input?: I };

/** Anything with a `subscribe`, an RxJS Observable included. Programs may return one; capabilities don't. */
export type Subscribable<T> = {
	subscribe(observer: { next: (value: T) => void; error: (error: unknown) => void; complete: () => void }): { unsubscribe(): void };
};

/** Defines a capability. `request` and `stream` are the usual way to call it. */
export function capability<O extends Schema, G extends Gives, I extends Schema = z.ZodUndefined, P extends Record<string, Schema> = {}>(
	definition: Definition<I, O, G, P>,
): Invokable<I, O, G, P> {
	const external = definition.external ?? true;
	return { effect: 'none', sensitive: false, approval: 'policy', ...definition, external, untrusted: definition.untrusted ?? external, projections: definition.projections ?? ({} as Projections<O, P>) };
}

/** What `request` and `stream` take: a definition without `gives`, which they fill in. */
type DefinitionOf<I extends Schema, O extends Schema, G extends Gives, P extends Record<string, Schema>> = Omit<Definition<I, O, G, P>, 'gives'>;

/** A capability that gives one value: `run` is an `async` function. */
export function request<O extends Schema, I extends Schema = z.ZodUndefined, P extends Record<string, Schema> = {}>(
	definition: DefinitionOf<I, O, 'one', P>,
): Invokable<I, O, 'one', P> {
	return capability<O, 'one', I, P>({ ...definition, gives: 'one' });
}

/** A capability that gives many values: `run` is an `async function*`, or returns an async iterable. */
export function stream<O extends Schema, I extends Schema = z.ZodUndefined, P extends Record<string, Schema> = {}>(
	definition: DefinitionOf<I, O, 'many', P>,
): Invokable<I, O, 'many', P> {
	return capability<O, 'many', I, P>({ ...definition, gives: 'many' });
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

/**
 * A capability's projection as a program imports it, by name, from the
 * capability's module: `import { count } from 'caps/mail/inbox'`. It takes
 * the capability's input and gives what the projection outputs, one value or
 * many as the capability does.
 */
export type ProjectionFn<T extends Callable & { projections: Record<string, { output: Schema }> }, K extends keyof T['projections']> = CapFn<{
	input: T['input'];
	output: T['projections'][K]['output'];
	gives: T['gives'];
}>;

// Declared here for types; programs get the implementations from sandbox/runtime.ts.

/** Waits `ms` milliseconds (at most 60 s). There is no setTimeout. */
export declare function sleep(ms: number): Promise<void>;

/** Runs an invokable and gives its first value. Kept for older programs; capabilities can be called directly. */
export declare function call<T extends Callable>(invokable: T, ...input: Args<T>): Promise<OutputOf<T>>;

/** Runs an invokable and gives every value as it arrives. */
export declare function values<T extends Callable>(invokable: T, ...input: Args<T>): AsyncIterable<OutputOf<T>>;
