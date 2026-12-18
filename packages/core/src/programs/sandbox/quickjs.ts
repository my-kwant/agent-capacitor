import variant from '@jitl/quickjs-wasmfile-release-sync';
import type { Observable } from 'rxjs';
import type { Gives } from '../../capability/define.ts';
import { Inbox } from './inbox.ts';
import {
	DefaultIntrinsics,
	newQuickJSWASMModuleFromVariant,
	type QuickJSContext,
	type QuickJSDeferredPromise,
	type QuickJSHandle,
	type QuickJSRuntime,
	type QuickJSSyncVariant,
	type QuickJSWASMModule,
} from 'quickjs-emscripten-core';

// Runs a bundled program in QuickJS. ../README.md describes a run and what crosses the boundary.

const SYNC = variant as unknown as QuickJSSyncVariant;
let loaded: Promise<QuickJSWASMModule> | undefined;

function quickjs(): Promise<QuickJSWASMModule> {
	if (!loaded) {
		loaded = newQuickJSWASMModuleFromVariant(SYNC);
	}

	return loaded;
}

/** CPU time per entry, not wall time: live programs wait a lot. */
const SLICE_MS = 2_000;
const MEMORY_BYTES = 128 * 1024 * 1024;
const STACK_BYTES = 1024 * 1024;

export type Host = {
	/** Subscribing starts the capability; a refused one fails there. */
	open(name: string, input: unknown): Observable<unknown>;
	/** Console output, for the user's screen, never the agent. */
	log(text: string): void;
	/** Called once, when the program starts. */
	started?(shape: Shape): void;
};

/** What a run gives, and its schemas as zod source. A program's "one" may still turn out to be none. */
export type Shape = { gives: Gives; schema?: string };

/** The longest a program may sleep in one call. */
const MAX_SLEEP_MS = 60_000;

/** Whether the program's background jobs have failed. Keeps the first error, which usually caused the rest. */
type SandboxHealth = { kind: 'running' } | { kind: 'failed'; error: Error };

function afterJobError(health: SandboxHealth, error: Error): SandboxHealth {
	if (health.kind === 'failed') {
		return health;
	}
	return { kind: 'failed', error };
}

/** A QuickJS context under the sandbox's limits. `startSlice` must be called before each entry into it. */
function newLimitedContext(module: QuickJSWASMModule) {
	const runtime = module.newRuntime();
	runtime.setMemoryLimit(MEMORY_BYTES);
	runtime.setMaxStackSize(STACK_BYTES);
	let sliceEndsAt = 0;
	runtime.setInterruptHandler(() => Date.now() > sliceEndsAt);
	const startSlice = () => {
		sliceEndsAt = Date.now() + SLICE_MS;
	};
	return { runtime, ctx: runtime.newContext({ intrinsics: DefaultIntrinsics }), startSlice };
}

/** A runtime stopped mid-job can fail to free; dropping the module gives the next run a fresh one. */
function dispose(ctx: QuickJSContext, runtime: QuickJSRuntime) {
	try {
		ctx.dispose();
		runtime.dispose();
	} catch {
		loaded = undefined;
	}
}

/** Runs `bundle` with `input` and gives the program's values until it ends or `signal` aborts. */
export async function* runInSandbox(bundle: string, input: unknown, host: Host, signal: AbortSignal): AsyncGenerator<unknown> {
	const { runtime, ctx, startSlice } = newLimitedContext(await quickjs());

	/** What each open capability has given and the program hasn't yet read. */
	const inboxes = new Map<number, Inbox>();
	const deferreds = new Set<QuickJSDeferredPromise>();
	let nextId = 1;
	let health: SandboxHealth = { kind: 'running' };

	/** Runs the program's pending jobs, such as code waiting on a promise that just settled. */
	const pump = () => {
		if (!runtime.alive) {
			return;
		}
		startSlice();
		const result = runtime.executePendingJobs();
		if (result.error) {
			health = afterJobError(health, new Error(describe(ctx, result.error)));
			result.error.dispose();
		}
	};

	/** A QuickJS promise settled by a host promise. */
	const promise = (work: () => Promise<QuickJSHandle | undefined>) => {
		const deferred = ctx.newPromise();
		deferreds.add(deferred);
		// Disposed once settled: a live view pulls forever, and each pull makes one.
		const settle = () => {
			deferreds.delete(deferred);
			deferred.dispose();
			pump();
		};
		work().then(
			(value) => {
				if (!deferred.alive) {
					value?.dispose();
					return;
				}
				deferred.resolve(value);
				value?.dispose();
				settle();
			},
			(err: unknown) => {
				if (!deferred.alive) {
					return;
				}
				const message = err instanceof Error ? err.message : String(err);
				const error = ctx.newError(message);
				deferred.reject(error);
				error.dispose();
				settle();
			},
		);
		return deferred.handle.dup();
	};

	/** Handles to dispose before the context. */
	const owned: QuickJSHandle[] = [];
	const keep = (handle: QuickJSHandle) => {
		owned.push(handle);
		return handle;
	};

	const hostObject = keep(ctx.newObject());
	const define = (name: string, fn: (...args: QuickJSHandle[]) => QuickJSHandle | undefined) => {
		const handle = ctx.newFunction(name, fn);
		ctx.setProp(hostObject, name, handle);
		handle.dispose();
	};

	define('open', (nameHandle, inputHandle) => {
		const name = ctx.getString(nameHandle);
		const input = JSON.parse(ctx.getString(inputHandle));
		return promise(async () => {
			const id = nextId++;
			// Subscribes now: the capability starts when the program opens it.
			inboxes.set(id, new Inbox(host.open(name, input), name));
			return ctx.newNumber(id);
		});
	});
	define('next', (idHandle) => {
		const inbox = inboxes.get(ctx.getNumber(idHandle));
		return promise(async () => {
			if (!inbox) {
				throw new Error('That capability is closed.');
			}
			const result = await inbox.take();
			if (result.done) {
				return ctx.null;
			}
			return ctx.newString(JSON.stringify(result.value ?? null));
		});
	});
	define('close', (idHandle) => {
		const id = ctx.getNumber(idHandle);
		inboxes.get(id)?.close();
		inboxes.delete(id);
		return undefined;
	});
	define('sleep', (msHandle) => {
		const requestedMs = ctx.getNumber(msHandle) || 0;
		const sleepMs = Math.max(0, Math.min(MAX_SLEEP_MS, requestedMs));
		return promise(() => {
			return new Promise<undefined>((resolve) => {
				const onAbort = () => {
					clearTimeout(timer);
					resolve(undefined);
				};
				const timer = setTimeout(() => {
					signal.removeEventListener('abort', onAbort);
					resolve(undefined);
				}, sleepMs);
				signal.addEventListener('abort', onAbort, { once: true });
			});
		});
	});
	define('log', (textHandle) => {
		host.log(ctx.getString(textHandle));
		return undefined;
	});

	const unwrap = (result: ReturnType<QuickJSContext['evalCode']>): QuickJSHandle => {
		if (result.error) {
			const message = describe(ctx, result.error);
			result.error.dispose();
			throw new Error(message);
		}
		return result.value;
	};
	const evaluate = (code: string, filename: string) => {
		startSlice();
		return unwrap(ctx.evalCode(code, filename, { type: 'global' }));
	};
	const callIn = (fn: QuickJSHandle, self: QuickJSHandle, ...args: QuickJSHandle[]) => {
		startSlice();
		return unwrap(ctx.callFunction(fn, self, ...args));
	};

	// One listener for the whole run, not one per pull.
	const aborted = new Promise<'aborted'>((resolve) => {
		if (signal.aborted) {
			resolve('aborted');
		} else {
			signal.addEventListener('abort', () => resolve('aborted'), { once: true });
		}
	});

	/** Calls an async function handle and waits for it, pumping jobs as host promises settle. */
	const awaitCall = async (fn: QuickJSHandle, self: QuickJSHandle): Promise<string | null> => {
		const handle = callIn(fn, self);
		const settled = ctx.resolvePromise(handle);
		handle.dispose();
		pump();
		const result = await Promise.race([settled, aborted]);
		if (health.kind === 'failed') {
			throw health.error;
		}
		if (result === 'aborted') {
			return null;
		}
		if (result.error) {
			const message = describe(ctx, result.error);
			result.error.dispose();
			throw new Error(message);
		}
		let value: string | null = null;
		if (ctx.typeof(result.value) === 'string') {
			value = ctx.getString(result.value);
		}
		result.value.dispose();
		return value;
	};

	try {
		// Wrapped in a function, the CommonJS bundle evaluates to its exports and declares nothing global.
		const wrappedBundle = `(function (module, exports) {\n${bundle}\nreturn module.exports;\n})({ exports: {} }, {})`;
		const exports = keep(evaluate(wrappedBundle, 'program.js'));
		const start = keep(ctx.getProp(exports, 'start'));
		const program = keep(ctx.getProp(exports, 'program'));
		const inputJson = keep(ctx.newString(JSON.stringify(input ?? null)));
		const puller = keep(callIn(start, ctx.undefined, program, hostObject, inputJson));
		const pull = keep(ctx.getProp(puller, 'pull'));
		const many = keep(ctx.getProp(puller, 'many'));
		const schema = keep(ctx.getProp(puller, 'schema'));
		if (host.started) {
			const shape: Shape = { gives: ctx.dump(many) === true ? 'many' : 'one' };
			if (ctx.typeof(schema) === 'string') {
				shape.schema = ctx.getString(schema);
			}
			host.started(shape);
		}
		while (!signal.aborted) {
			const json = await awaitCall(pull, puller);
			if (json === null) {
				return;
			}
			yield JSON.parse(json);
		}
	} finally {
		for (const handle of owned) {
			if (handle.alive) {
				handle.dispose();
			}
		}
		for (const inbox of inboxes.values()) {
			inbox.close();
		}
		inboxes.clear();
		for (const deferred of deferreds) {
			deferred.dispose();
		}
		dispose(ctx, runtime);
	}
}

/** The schemas a program declares, as zod source. */
export function declaredSchemas(bundle: string): Promise<string | undefined> {
	return askModule(bundle, 'schemasOf');
}

/** The output schema a program declares, as JSON Schema text. It is the program's own claim: read it with `outputContract`. */
export function declaredOutput(bundle: string): Promise<string | undefined> {
	return askModule(bundle, 'outputJsonSchemaOf');
}

/**
 * What one of the runtime's functions says of a program, from loading it without
 * calling it. There is no host, so it reaches no capability. Throws if the
 * module fails to load.
 */
async function askModule(bundle: string, question: 'schemasOf' | 'outputJsonSchemaOf'): Promise<string | undefined> {
	const { runtime, ctx, startSlice } = newLimitedContext(await quickjs());
	startSlice();
	try {
		const wrappedBundle = `(function (module, exports) {\n${bundle}\nreturn module.exports.${question}(module.exports.program);\n})({ exports: {} }, {})`;
		const result = ctx.evalCode(wrappedBundle, 'program.js', { type: 'global' });
		if (result.error) {
			const message = describe(ctx, result.error);
			result.error.dispose();
			throw new Error(message);
		}
		const answer = ctx.typeof(result.value) === 'string' ? ctx.getString(result.value) : undefined;
		result.value.dispose();
		return answer;
	} finally {
		dispose(ctx, runtime);
	}
}

function describe(ctx: QuickJSContext, handle: QuickJSHandle): string {
	const error = ctx.dump(handle) as { name?: string; message?: string } | string;
	if (typeof error !== 'object' || error === null) {
		return String(error);
	}
	if (error.message === 'interrupted') {
		return 'The program used too much CPU and was stopped.';
	}
	if (error.name) {
		return `${error.name}: ${error.message}`;
	}
	return String(error.message);
}
