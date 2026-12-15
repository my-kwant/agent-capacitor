import type { z } from 'zod';

// What a developer writes. Capabilities import this file; programs get its types
// as "a-jit", and programs/sandbox/runtime.ts when they run.

export type Effect = 'none' | 'mutating' | 'destructive';
type Schema = z.ZodType;

/**
 * When `signal` aborts, the run is over: release everything (timers, sockets,
 * listeners). An AbortError it causes ends the run quietly.
 */
export type RunOptions = { signal: AbortSignal };

/** One value, from a promise; many, from an async iterable; or none, for something done rather than read. */
export type Gives = 'one' | 'many' | 'none';

/** Without an `input` schema, input is `undefined`: write `async () => …` or `(_, { signal })`. */
export type RunOne<I extends Schema, O extends Schema> = (input: z.output<I>, opts: RunOptions) => Promise<z.input<O>>;
export type RunMany<I extends Schema, O extends Schema> = (input: z.output<I>, opts: RunOptions) => AsyncIterable<z.input<O>>;
export type RunNone<I extends Schema> = (input: z.output<I>, opts: RunOptions) => Promise<void>;

type Run<I extends Schema, O extends Schema, G extends Gives> = G extends 'one' ? RunOne<I, O> : G extends 'many' ? RunMany<I, O> : RunNone<I>;

/**
 * A narrower view of the output. `transform` runs on the host, so programs never
 * see the values it was made from.
 *
 * `sensitive` defaults to the capability's own. `false` lets an agent read this
 * view of data it may not read, for every input, and the agent picks the input:
 * a count over a mail search tells whether any mail mentions "biopsy". Use it
 * only for a view that is harmless whatever is asked.
 */
type Projection<O extends Schema, R extends Schema = Schema> = {
	description: string;
	output: R;
	transform: (data: z.output<O>) => z.input<R>;
	sensitive?: boolean;
};

/** `P` maps each name to its output schema, so each `transform` is checked against its own. */
type Projections<O extends Schema, P extends Record<string, Schema>> = {
	[K in keyof P]: Projection<O, P[K]>;
};

type Labels = {
	/** Whether it changes anything; if so, it asks first unless a rule allows it. Defaults to "none", and to "mutating" for `action`. */
	effect?: Effect;
	/** Its output is private to the user. Defaults to false. */
	sensitive?: boolean;
	/** Its input leaves the local network. Defaults to true, so a forgotten flag fails safe. */
	external?: boolean;
	/**
	 * Its output is outside text (mail, news, web pages) that could carry
	 * instructions, so a change asks after an agent reads it. Defaults to
	 * `external`. Set it on a local capability that stores outside text; turn it
	 * off for one that returns only numbers.
	 */
	untrusted?: boolean;
	/**
	 * "always": every run asks first, whatever the agent's rules say. For what
	 * should be seen each time: unlocking a door, spending money. Defaults to
	 * "policy".
	 */
	approval?: 'policy' | 'always';
};

/** What a capability's file exports: what was written, with defaults filled in. One that gives none has no `output`. */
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
	projections: Projections<O, P>;
};

type Written<I extends Schema> = Labels & { description: string; input?: I };

/** Gives one value: `run` is an `async` function. */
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

/** Gives many values: `run` is an `async function*`, or returns an async iterable such as Node's `on(emitter, name, { signal })`. */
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

/** Does something and gives nothing back. It asks first, unless `effect: 'none'` says it is harmless to repeat. */
export function action<I extends Schema = z.ZodUndefined>(definition: Written<I> & { run: RunNone<I> }): Capability<I, Schema, 'none', {}> {
	return {
		effect: 'mutating',
		sensitive: false,
		approval: 'policy',
		...definition,
		external: definition.external ?? true,
		// Nothing comes back, so no outside text does.
		untrusted: false,
		output: undefined,
		gives: 'none',
		projections: {},
	};
}

/** Such as an RxJS Observable. Programs may return one; capabilities don't. */
export type Subscribable<T> = {
	subscribe(observer: { next: (value: T) => void; error: (error: unknown) => void; complete: () => void }): { unsubscribe(): void };
};

// Below: how programs see capabilities, and each other.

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
/** What a capability or program gives, per value when it gives many. */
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

/** Read from `forEach`: RxJS overloads `subscribe`, and inference picks its deprecated form. */
type Emitted<S> = S extends { forEach(next: (value: infer V) => void, ...rest: any[]): unknown } ? V : S extends Subscribable<infer V> ? V : unknown;

/** A capability as a program calls it. Its schemas stay on it for reuse, as in `z.array(quote.output)`. */
export type CapFn<T extends Callable> = (T extends { gives: 'many' }
	? (...input: Args<T>) => AsyncGenerator<OutputOf<T>, void, undefined>
	: T extends { gives: 'none' }
	? (...input: Args<T>) => Promise<void>
	: (...input: Args<T>) => Promise<OutputOf<T>>) & { input: T['input']; output: T['output'] };

/** A projection as a program calls it: `import { count } from 'caps/mail/inbox'`. It takes the capability's input. */
export type ProjectionFn<T extends Callable & { projections: Record<string, { output: Schema }> }, K extends keyof T['projections']> = CapFn<{
	input: T['input'];
	output: T['projections'][K]['output'];
	gives: T['gives'];
}>;

/** Waits `ms` milliseconds (at most 60 s). There is no setTimeout. */
export declare function sleep(ms: number): Promise<void>;
