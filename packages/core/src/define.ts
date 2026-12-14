import type { z } from 'zod';

// What a developer writes: a capability, with `request`, `stream` or `action`.
// Capabilities import this file. Programs import it as "a-jit" for their
// types, and inside the sandbox get sandbox/runtime.ts, where a capability is
// a function that calls the host.

export type Effect = 'none' | 'mutating' | 'destructive';
type Schema = z.ZodType;

/**
 * Given to every run. When `signal` aborts, the run is over: release
 * everything (timers, sockets, listeners). The runtime aborts it when the
 * last reader leaves or a time limit passes, and a rejection caused by the
 * abort, such as an AbortError, ends the run quietly.
 */
export type RunOptions = { signal: AbortSignal };

/**
 * What a run gives: one value, from a promise; many, from an async iterable;
 * or none, for something done rather than read, such as a restart or a
 * notification. "none" is not a stream that happened to end empty: that
 * stays "many".
 */
export type Gives = 'one' | 'many' | 'none';

/**
 * `run` for each kind. Input comes first; without an `input` schema it is
 * `undefined`, so write `async () => …` or `(_, { signal })`.
 */
export type RunOne<I extends Schema, O extends Schema> = (input: z.output<I>, opts: RunOptions) => Promise<z.input<O>>;
export type RunMany<I extends Schema, O extends Schema> = (input: z.output<I>, opts: RunOptions) => AsyncIterable<z.input<O>>;
export type RunNone<I extends Schema> = (input: z.output<I>, opts: RunOptions) => Promise<void>;

/** `run` for one kind. With `G` left open, this is any kind. */
type Run<I extends Schema, O extends Schema, G extends Gives> = G extends 'one' ? RunOne<I, O> : G extends 'many' ? RunMany<I, O> : RunNone<I>;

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
type Projection<O extends Schema, R extends Schema = Schema> = {
	description: string;
	output: R;
	transform: (data: z.output<O>) => z.input<R>;
	sensitive?: boolean;
};

/**
 * Projections by name. `P` maps each name to its output schema, so each
 * `transform` is checked against its own `output`, not against any schema.
 */
type Projections<O extends Schema, P extends Record<string, Schema>> = {
	[K in keyof P]: Projection<O, P[K]>;
};

/** What every capability says about itself, whatever it gives. */
type Labels = {
	/**
	 * Whether it changes anything. Anything but "none" asks before it runs.
	 * Defaults to "none" for `request` and `stream`, and to "mutating" for
	 * `action`, which exists to do something.
	 */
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
};

/**
 * A capability, with its defaults filled in: what `request`, `stream` and
 * `action` return, and what a capability's file exports. `G` keeps the kind,
 * so a program that calls it knows to await one value, iterate many, or await
 * nothing. One that gives none has no `output` and no projections.
 */
export type Capability<
	I extends Schema = Schema,
	O extends Schema = Schema,
	G extends Gives = Gives,
	P extends Record<string, Schema> = Record<string, Schema>,
> = Required<Labels> & {
	description: string;
	input?: I;
	output: G extends 'none' ? undefined : O;
	gives: G;
	run: Run<I, O, G>;
	/** Other views of its output, by name. */
	projections: Projections<O, P>;
};

/** What the three wrappers take in common. They fill in `gives` and the defaults. */
type Written<I extends Schema> = Labels & { description: string; input?: I };

/** A capability that gives one value: `run` is an `async` function. The runtime parses input before `run` and the value after it. */
export function request<O extends Schema, I extends Schema = z.ZodUndefined, P extends Record<string, Schema> = {}>(
	definition: Written<I> & { output: O; run: RunOne<I, O>; projections?: Projections<O, P> },
): Capability<I, O, 'one', P> {
	const external = definition.external ?? true;
	return {
		effect: 'none',
		sensitive: false,
		approval: 'policy',
		...definition,
		external,
		untrusted: definition.untrusted ?? external,
		gives: 'one',
		projections: definition.projections ?? ({} as Projections<O, P>),
	};
}

/** A capability that gives many values: `run` is an `async function*`, or returns an async iterable such as Node's `on(emitter, name, { signal })`. */
export function stream<O extends Schema, I extends Schema = z.ZodUndefined, P extends Record<string, Schema> = {}>(
	definition: Written<I> & { output: O; run: RunMany<I, O>; projections?: Projections<O, P> },
): Capability<I, O, 'many', P> {
	const external = definition.external ?? true;
	return {
		effect: 'none',
		sensitive: false,
		approval: 'policy',
		...definition,
		external,
		untrusted: definition.untrusted ?? external,
		gives: 'many',
		projections: definition.projections ?? ({} as Projections<O, P>),
	};
}

/**
 * A capability that gives nothing: something done, not read. `run` is an
 * `async` function that returns nothing; there is no `output` to invent.
 * Because it exists to do something, its `effect` defaults to "mutating", so
 * it asks first; say `effect: 'none'` for one that is harmless to repeat.
 */
export function action<I extends Schema = z.ZodUndefined>(definition: Written<I> & { run: RunNone<I> }): Capability<I, Schema, 'none', {}> {
	return {
		effect: 'mutating',
		sensitive: false,
		approval: 'policy',
		...definition,
		external: definition.external ?? true,
		// It gives nothing, so there is no outside text to come back.
		untrusted: false,
		output: undefined,
		gives: 'none',
		projections: {},
	};
}

/** Anything with a `subscribe`, an RxJS Observable included. Programs may return one; capabilities don't. */
export type Subscribable<T> = {
	subscribe(observer: { next: (value: T) => void; error: (error: unknown) => void; complete: () => void }): { unsubscribe(): void };
};

// ─── For programs ────────────────────────────────────────────────────────────

type Callable = { input?: Schema; output?: Schema; gives?: Gives };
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
   * function, one that gives many gives them to `for await`, and one that
   * gives none is an async function that returns nothing. Its schemas stay on
   * it for reuse (`quote.output`, `z.array(quote.output)`). Every call goes
   * through the host, which checks policy and records what the program touched.
   */
export type CapFn<T extends Callable> = (T extends { gives: 'many' }
	? (...input: Args<T>) => AsyncGenerator<OutputOf<T>, void, undefined>
	: T extends { gives: 'none' }
	? (...input: Args<T>) => Promise<void>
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

// Declared here for types; programs get the implementation from sandbox/runtime.ts.

/** Waits `ms` milliseconds (at most 60 s). There is no setTimeout. */
export declare function sleep(ms: number): Promise<void>;
