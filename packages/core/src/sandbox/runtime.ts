// "a-jit" as a program sees it inside QuickJS. Same shapes as define.ts, but
// capabilities are stubs that call out to the host. Bundled with the program
// by esbuild; never runs in Node.
//
// The host hands its functions to `start`, which keeps them in this module's
// scope. Nothing is on globalThis, so a program can't reach or replace them.

import type { Invokable, Subscribable } from '../define.ts';
import { invoke } from '../invoke.ts';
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

/** An invokable as a program defines it. Unlike define.ts, `output` may be missing. */
type ProgramInvokable = {
  input?: Schema;
  output?: Schema;
  run: (input: unknown, opts: any) => any;
  /** Set on capability stubs: the capability's name. */
  __cap?: string;
};

/** As on the host: `gives` says whether `run` returns a promise or an async iterable. */
export function capability(definition: any): ProgramInvokable {
  return { effect: 'none', sensitive: false, external: true, ...definition };
}

export function request(definition: any): ProgramInvokable {
  return capability({ ...definition, gives: 'one' });
}

export function stream(definition: any): ProgramInvokable {
  return capability({ ...definition, gives: 'many' });
}

/**
 * Made by the bundler for `import x from "caps/<group>/<name>"`: the
 * capability as a function. One that gives one value returns a promise of it;
 * one that gives many returns an async generator, as the program's types say.
 * Never both in one object: RxJS's `from()` takes anything with `then` for a
 * promise, and would read one value of a stream. It keeps its real schemas
 * for reuse, and works with `call` and `values` too. The host validates
 * values, so they aren't parsed again here.
 */
export function __cap(name: string, many: boolean, schemas: { input?: Schema; output: Schema }) {
  const fn = many ? (input?: unknown) => fromHost(name, input) : (input?: unknown) => firstFromHost(name, input);
  return Object.assign(fn, schemas, { __cap: name });
}

async function firstFromHost(name: string, input: unknown): Promise<unknown> {
  for await (const value of fromHost(name, input)) {
    return value;
  }
  throw new Error(`caps/${name} ended without giving a value.`);
}

/** Programs inside the sandbox are stopped by the host, never by a signal of their own. */
const SIGNAL_THAT_NEVER_ABORTS = {
  aborted: false,
  addEventListener() {},
  removeEventListener() {},
} as unknown as AbortSignal;

/** Stands in for a missing output schema: passes values through. */
const UNCHECKED: Schema = { parse: (value) => value };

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

type OnKind = (many: boolean) => void;

/** Runs an invokable defined inside the program, with the same `invoke` the host uses. */
function local(invokable: ProgramInvokable, input: unknown, onKind?: OnKind): AsyncGenerator<unknown> {
  const withOutput = { ...invokable, output: invokable.output ?? UNCHECKED } as unknown as Invokable;
  return invoke(withOutput, input, SIGNAL_THAT_NEVER_ABORTS, onKind);
}

/**
 * A program that is a plain function. What it returns says what it gives,
 * as for `run`: an async generator gives many values, a promise one.
 */
function plain(fn: (input: unknown) => unknown, input: unknown, onKind?: OnKind): AsyncGenerator<unknown> {
  return local({ run: () => fn(input) } as ProgramInvokable, undefined, onKind);
}

export function values(invokable: ProgramInvokable, input?: unknown, onKind?: OnKind): AsyncIterable<unknown> {
  if (invokable.__cap) {
    return fromHost(invokable.__cap, input);
  }
  if (typeof invokable === 'function') {
    return plain(invokable, input, onKind);
  }
  return local(invokable, input, onKind);
}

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

export async function call(invokable: ProgramInvokable, input?: unknown): Promise<unknown> {
  for await (const value of values(invokable, input)) {
    return value;
  }
  throw new Error('It ended without giving a value.');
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

type ProgramModule = { default: ProgramInvokable | Subscribable<unknown>; input?: Schema; output?: Schema };

/**
 * The default export as something to run. An Observable exported as it is
 * (`export default from(x()).pipe(…)`) runs as a plain function returning it.
 */
function programOf(module: ProgramModule): ProgramInvokable {
  const exported = module.default;
  if (typeof exported !== 'function' && typeof (exported as Subscribable<unknown>)?.subscribe === 'function') {
    return (() => exported) as unknown as ProgramInvokable;
  }
  return exported as ProgramInvokable;
}

/** The schemas a program declares, as zod source ("input: …\noutput: …"), or null if none. */
function declaredSchemaSource(module: ProgramModule): string | null {
  const program = programOf(module);
  const isPlainFunction = typeof program === 'function';
  const declared = {
    input: isPlainFunction ? module.input : program.input,
    output: isPlainFunction ? module.output : program.output,
  };
  const lines: string[] = [];
  for (const key of ['input', 'output'] as const) {
    const schema = declared[key];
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
 * Called once by the host with the program's module. Gives a puller: each
 * `pull()` resolves to the program's next value as JSON, or null when it ends.
 * The default export is a plain function or one made with capability();
 * an `input` export, if any, parses the input first. Also says whether the
 * program gives many values, and the schemas it declares, as zod source.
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
  const isPlainFunction = typeof program === 'function';

  const rawInput = JSON.parse(inputJson) ?? undefined;
  let input = rawInput;
  if (isPlainFunction && module.input) {
    input = module.input.parse(rawInput ?? {});
  }

  // The first next() calls the program and sees what it returns, before its
  // first await, so whether it gives many values is known right after.
  let many = false;
  const iterator = values(program, input, (givesManyValues) => (many = givesManyValues))[Symbol.asyncIterator]();
  let pending: Promise<IteratorResult<unknown>> | undefined = iterator.next();
  return {
    pull: async () => {
      const next = pending ?? iterator.next();
      pending = undefined;
      const result = await next;
      if (result.done) {
        return null;
      }
      return JSON.stringify(result.value);
    },
    many,
    schema: declaredSchemaSource(module),
  };
}
