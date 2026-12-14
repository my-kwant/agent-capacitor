import variant from '@jitl/quickjs-wasmfile-release-sync';
import type { Observable } from 'rxjs';
import type { Gives } from '../define.ts';
import { Inbox } from './inbox.ts';
import {
	DefaultIntrinsics,
	newQuickJSWASMModuleFromVariant,
	type QuickJSContext,
	type QuickJSDeferredPromise,
	type QuickJSHandle,
	type QuickJSSyncVariant,
	type QuickJSWASMModule,
} from 'quickjs-emscripten-core';

// Runs a bundled program in QuickJS. The bundle's exports come back as a
// handle; the host passes its three functions (open a capability, take its
// next value, close it) to the runtime's `start` as an argument. Nothing is
// put on globalThis. All values cross as JSON strings.

const SYNC = variant as unknown as QuickJSSyncVariant;
let loaded: Promise<QuickJSWASMModule> | undefined;

function quickjs(): Promise<QuickJSWASMModule> {
	if (!loaded) {
		loaded = newQuickJSWASMModuleFromVariant(SYNC);
	}

	return loaded;
}

/** CPU time per entry into the sandbox, not wall time: live programs wait a lot. */
const SLICE_MS = 2_000;
const MEMORY_BYTES = 128 * 1024 * 1024;

export type Host = {
	/** A capability's values for the program. Subscribing starts it; one that is refused fails when subscribed. */
	open(name: string, input: unknown): Observable<unknown>;
	/** Where the program's console output goes: the user's screen, never the agent. */
	log(text: string): void;
	/** Told once the program starts: what it gives, and the schemas it declares. */
	started?(shape: Shape): void;
};

/**
 * What a run gives, and its schemas as zod source ("input: …\noutput: …"). A
 * capability's are known before it runs. A program's are known once it starts,
 * and then only whether it gives many: "one" may still turn out to be none,
 * which shows when it ends without a value.
 */
export type Shape = { gives: Gives; schema?: string };

/** The longest a program may sleep in one call. */
const MAX_SLEEP_MS = 60_000;

/**
 * Whether the program's background jobs have failed. It only ever moves from
 * running to failed, and keeps the first error: later ones are usually caused
 * by it.
 */
type SandboxHealth = { kind: 'running' } | { kind: 'failed'; error: Error };

function afterJobError(health: SandboxHealth, error: Error): SandboxHealth {
	if (health.kind === 'failed') {
		return health;
	}
	return { kind: 'failed', error };
}

/**
 * Runs `bundle` with `input` and gives the program's values until it ends or `signal` aborts.
 *
 * The flow:
 *   1. Make a QuickJS runtime with memory, stack and CPU-time limits.
 *   2. Build `hostObject`: open/next/close a capability, sleep, and log. Each
 *      asynchronous one returns a QuickJS promise settled by a host promise
 *      (`promise`), and settling it runs the program's pending jobs (`pump`).
 *   3. Evaluate the bundle, call its `start` with the program and the host
 *      object, and tell the host the program's shape.
 *   4. Loop: call `pull` and wait for its promise (`awaitCall`), yielding
 *      each value, until the program ends or the signal aborts.
 *   5. `finally` disposes every handle, closes open capabilities, and frees
 *      the runtime.
 */
export async function* runInSandbox(bundle: string, input: unknown, host: Host, signal: AbortSignal): AsyncGenerator<unknown> {
	const module = await quickjs();
	const runtime = module.newRuntime();
	runtime.setMemoryLimit(MEMORY_BYTES);
	runtime.setMaxStackSize(1024 * 1024);
	/** When the current slice of CPU time runs out. QuickJS checks it as it runs. */
	let sliceEndsAt = 0;
	runtime.setInterruptHandler(() => Date.now() > sliceEndsAt);
	const ctx = runtime.newContext({ intrinsics: DefaultIntrinsics });

	/** What each open capability has given and the program hasn't yet read. */
	const inboxes = new Map<number, Inbox>();
	const deferreds = new Set<QuickJSDeferredPromise>();
	let nextId = 1;
	let health: SandboxHealth = { kind: 'running' };

	const startSlice = () => {
		sliceEndsAt = Date.now() + SLICE_MS;
	};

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
		try {
			ctx.dispose();
			runtime.dispose();
		} catch {
			// A runtime stopped mid-job can fail to free; drop the module so the next run gets a fresh one.
			loaded = undefined;
		}
	}
}

/**
 * The schemas a bundled program declares (`export const input`, `output`), as
 * zod source, without running it: the bundle is loaded, which runs the
 * module's top level under the same limits as a run, and its function is
 * never called. There is no host, so nothing it does reaches a capability.
 * Undefined if it declares none; throws if the module fails to load.
 */
export async function declaredSchemas(bundle: string): Promise<string | undefined> {
	const module = await quickjs();
	const runtime = module.newRuntime();
	runtime.setMemoryLimit(MEMORY_BYTES);
	runtime.setMaxStackSize(1024 * 1024);
	const sliceEndsAt = Date.now() + SLICE_MS;
	runtime.setInterruptHandler(() => Date.now() > sliceEndsAt);
	const ctx = runtime.newContext({ intrinsics: DefaultIntrinsics });
	try {
		const wrappedBundle = `(function (module, exports) {\n${bundle}\nreturn module.exports.schemasOf(module.exports.program);\n})({ exports: {} }, {})`;
		const result = ctx.evalCode(wrappedBundle, 'program.js', { type: 'global' });
		if (result.error) {
			const message = describe(ctx, result.error);
			result.error.dispose();
			throw new Error(message);
		}
		const schema = ctx.typeof(result.value) === 'string' ? ctx.getString(result.value) : undefined;
		result.value.dispose();
		return schema;
	} finally {
		try {
			ctx.dispose();
			runtime.dispose();
		} catch {
			loaded = undefined;
		}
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
