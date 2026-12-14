// "a-jit" as a program sees it inside QuickJS: capabilities are functions
// that call out to the host, and `start` runs the program's default export.
// Bundled with the program by esbuild; never runs in Node.
//
// The host hands its functions to `start`, which keeps them in this module's
// scope. Nothing is on globalThis, so a program can't reach or replace them.

import type { Gives, Subscribable } from '../define.ts';
import { givesMany, isAsyncIterable, valuesOf } from '../invoke.ts';
import { zodSource } from '../zod-source.ts';

/** What the host gives `start`. Values cross as JSON strings. */
type Host = {
	open(name: string, input: string): Promise<number>;
	next(id: number): Promise<string | null>;
	close(id: number): void;
	sleep(ms: number): Promise<void>;
	log(text: string): void;
};

let host: Host | undefined;

type Schema = { parse(value: unknown): unknown };

/**
 * Made by the bundler for `import x from "caps/<group>/<name>"`: the
 * capability as a function. One that gives one value returns a promise of
 * it; one that gives many returns an async generator; one that gives none
 * returns a promise of nothing. Never two in one object: RxJS's `from()`
 * takes anything with `then` for a promise, and would read one value of a
 * stream. It keeps its real schemas for reuse. The host validates values, so
 * they aren't parsed again here.
 */
export function __cap(name: string, gives: Gives, schemas: { input?: Schema; output?: Schema }) {
	const call = {
		one: (input?: unknown) => firstFromHost(name, input),
		many: (input?: unknown) => fromHost(name, input),
		none: (input?: unknown) => doneOnHost(name, input),
	};
	return Object.assign(call[gives], schemas);
}

async function firstFromHost(name: string, input: unknown): Promise<unknown> {
	for await (const value of fromHost(name, input)) {
		return value;
	}
	throw new Error(`caps/${name} ended without giving a value.`);
}

async function doneOnHost(name: string, input: unknown): Promise<void> {
	for await (const _nothing of fromHost(name, input)) {
		// It gives none: wait for it to be done.
	}
}

async function* fromHost(name: string, input: unknown): AsyncGenerator<unknown> {
	if (!host) {
		throw new Error('The program is not running.');
	}
	const { open, next, close } = host;
	const id = await open(name, JSON.stringify(input ?? null));
	try {
		while (true) {
			const json = await next(id);
			if (json === null) {
				return;
			}
			yield JSON.parse(json);
		}
	} finally {
		close(id);
	}
}

/** `request`, `stream` and `action` define capabilities, which a developer writes. A program is a plain function. */
function notForPrograms(wrapper: string) {
	return () => {
		throw new Error(`${wrapper}() defines a capability, which only a developer writes. A program's default export is a plain function: export default async function (input) { … }`);
	};
}
export const request = notForPrograms('request');
export const stream = notForPrograms('stream');
export const action = notForPrograms('action');

/** Programs inside the sandbox are stopped by the host, never by a signal of their own. */
const SIGNAL_THAT_NEVER_ABORTS = {
	aborted: false,
	addEventListener() { },
	removeEventListener() { },
} as unknown as AbortSignal;

/**
 * Gives the program setTimeout and setInterval, made of the host's sleep, for
 * RxJS's time operators (interval, timer, debounceTime). The bundle calls it
 * only when programs may import RxJS; otherwise the sandbox has no timers.
 * Safe before `start`: the timers reach the host only when called.
 */
export function installTimers() {
	let nextId = 1;
	const live = new Set<number>();
	// The host sleeps at most 60 s at a time.
	const wait = async (ms: number) => {
		let left = Math.max(0, ms);
		do {
			const step = Math.min(left, 60_000);
			await sleep(step);
			left -= step;
		} while (left > 0);
	};
	const timers = globalThis as Record<string, unknown>;
	timers.setTimeout = (fn: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => {
		const id = nextId++;
		live.add(id);
		void wait(ms).then(() => {
			if (live.delete(id)) {
				fn(...args);
			}
		});
		return id;
	};
	timers.setInterval = (fn: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => {
		const id = nextId++;
		live.add(id);
		const tick = async (): Promise<void> => {
			await wait(Math.max(1, ms));
			if (live.has(id)) {
				fn(...args);
				return tick();
			}
		};
		void tick();
		return id;
	};
	timers.clearTimeout = (id: number) => live.delete(id);
	timers.clearInterval = (id: number) => live.delete(id);
}

/** Waits `ms` milliseconds (at most 60 s). QuickJS has no setTimeout. */
export function sleep(ms: number): Promise<void> {
	if (!host) {
		throw new Error('The program is not running.');
	}
	return host.sleep(ms);
}

function formatForLog(value: unknown): string {
	if (typeof value === 'string') {
		return value;
	}
	try {
		return JSON.stringify(value);
	} catch {
		return String(value);
	}
}

/** QuickJS has no console; this one prints on the user's screen. */
function installConsole(log: (text: string) => void) {
	const print = (...args: unknown[]) => {
		log(args.map(formatForLog).join(' '));
	};
	(globalThis as any).console = { log: print, info: print, warn: print, error: print };
}

type Program = (input: unknown) => unknown;
type ProgramModule = { default: Program | Subscribable<unknown>; input?: Schema; output?: Schema };

/**
 * The default export as a function to call. An Observable exported as it is
 * (`export default from(x()).pipe(…)`) runs as a function returning it.
 */
function programOf(module: ProgramModule): Program {
	const exported = module.default;
	if (typeof exported === 'function') {
		return exported;
	}
	if (typeof exported?.subscribe === 'function') {
		return () => exported;
	}
	throw new Error("A program's default export is a function, or an Observable: export default async function (input) { … }");
}

/** The schemas a program declares (`export const input`, `export const output`), as zod source, or null if none. */
function declaredSchemaSource(module: ProgramModule): string | null {
	const lines: string[] = [];
	for (const key of ['input', 'output'] as const) {
		const schema = module[key];
		if (schema && '_zod' in schema) {
			lines.push(`${key}: ${zodSource(schema as never)}`);
		}
	}
	if (lines.length === 0) {
		return null;
	}
	return lines.join('\n');
}

/**
 * For the host at save: the schemas the module declares, without starting
 * the program. Loading the module ran its top level, and nothing else.
 */
export function schemasOf(module: ProgramModule): string | null {
	return declaredSchemaSource(module);
}

/**
 * What the program gives, from what its function returned: every value of an
 * async iterable or an Observable; the one value a promise resolves to; or
 * nothing, when that value is undefined.
 */
async function* valuesFrom(result: unknown): AsyncGenerator<unknown> {
	if (isAsyncIterable(result)) {
		yield* result;
		return;
	}
	if (givesMany(result)) {
		yield* valuesOf(result as Subscribable<unknown>, SIGNAL_THAT_NEVER_ABORTS);
		return;
	}
	const value = await result;
	if (value !== undefined) {
		yield value;
	}
}

/**
 * Called once by the host with the program's module. Gives a puller: each
 * `pull()` resolves to the program's next value as JSON, or null when it ends.
 * An `input` export, if any, parses the input first. Also says whether the
 * program gives many values, which is known as soon as its function returns,
 * and the schemas it declares, as zod source. Whether a program that doesn't
 * give many gives one value or none is known only when it ends.
 */
export function start(module: ProgramModule, givenHost: Host, inputJson: string) {
	if (host) {
		throw new Error('Already started.');
	}
	host = givenHost;
	installConsole(givenHost.log);

	if (module.default === undefined) {
		throw new Error('The program has no default export.');
	}
	const program = programOf(module);

	const rawInput = JSON.parse(inputJson) ?? undefined;
	const input = module.input ? module.input.parse(rawInput ?? {}) : rawInput;

	// Called here, not on the first pull, so what it returns says at once whether it gives many.
	let result: unknown;
	try {
		result = program(input);
	} catch (error) {
		result = Promise.reject(error);
	}
	const iterator = valuesFrom(result);
	// Started at once, so a rejection always has a reader.
	let pending: Promise<IteratorResult<unknown>> | undefined = iterator.next();
	return {
		pull: async () => {
			const next = pending ?? iterator.next();
			pending = undefined;
			const pulled = await next;
			if (pulled.done) {
				return null;
			}
			return JSON.stringify(pulled.value);
		},
		many: givesMany(result),
		schema: declaredSchemaSource(module),
	};
}
