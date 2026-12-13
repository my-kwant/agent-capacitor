// "a-jit" as a program sees it inside QuickJS. Same shapes as define.ts, but
// capabilities are stubs that call out to the host. Bundled with the program
// by esbuild; never runs in Node.
//
// The host hands its functions to `start`, which keeps them in this module's
// scope. Nothing is on globalThis, so a program can't reach or replace them.

import type { Invokable } from '../define.ts';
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
type InvokableType = 'request' | 'stream' | 'event';

/** An invokable as a program defines it. Unlike define.ts, `output` may be missing. */
type ProgramInvokable = {
  type: InvokableType;
  input?: Schema;
  output?: Schema;
  run: (input: unknown, opts: any) => any;
  /** Set on capability stubs: the capability's name. */
  __cap?: string;
};

function definer(type: InvokableType) {
  return (config: any): ProgramInvokable => {
    return { effect: 'none', sensitive: false, external: true, ...config, type };
  };
}

export const request = definer('request');
export const stream = definer('stream');
export const event = definer('event');

/**
 * Made by the bundler for `import x from "caps/<group>/<name>"`: the
 * capability as a function. A request resolves to its value; a stream or event
 * is an async generator. It keeps its real schemas for reuse, and works with
 * `call` and `values` too. The host validates values, so they aren't parsed
 * again here.
 */
export function __cap(name: string, type: InvokableType, schemas: { input?: Schema; output: Schema }) {
  let fn: (input?: unknown) => unknown;
  if (type === 'request') {
    fn = async (input?: unknown) => {
      for await (const value of fromHost(name, input)) {
        return value;
      }
      throw new Error(`caps/${name} ended without giving a value.`);
    };
  } else {
    fn = (input?: unknown) => fromHost(name, input);
  }
  return Object.assign(fn, schemas, { type, __cap: name });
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

/** Runs an invokable defined inside the program, with the same `invoke` the host uses. */
function local(invokable: ProgramInvokable, input: unknown): AsyncGenerator<unknown> {
  const withOutput = { ...invokable, output: invokable.output ?? UNCHECKED } as unknown as Invokable;
  return invoke(withOutput, input, SIGNAL_THAT_NEVER_ABORTS);
}

/** A program that is a plain function: an async function gives one value, an async generator many. */
async function* plain(fn: (input: unknown) => unknown, input: unknown): AsyncGenerator<unknown> {
  const result = fn(input) as any;
  const isIterable = result && typeof result[Symbol.asyncIterator] === 'function';
  if (isIterable) {
    yield* result;
  } else {
    yield await result;
  }
}

export function values(invokable: ProgramInvokable, input?: unknown): AsyncIterable<unknown> {
  if (invokable.__cap) {
    return fromHost(invokable.__cap, input);
  }
  if (typeof invokable === 'function') {
    return plain(invokable, input);
  }
  return local(invokable, input);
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

type ProgramModule = { default: ProgramInvokable; input?: Schema; output?: Schema };

/** The schemas a program declares, as zod source ("input: …\noutput: …"), or null if none. */
function declaredSchemaSource(module: ProgramModule): string | null {
  const program = module.default;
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
 * The default export is a plain function or one made with request/stream/event;
 * an `input` export, if any, parses the input first. Also says whether the
 * program gives many values, and the schemas it declares, as zod source.
 */
export function start(module: ProgramModule, givenHost: Host, inputJson: string) {
  if (host) {
    throw new Error('Already started.');
  }
  host = givenHost;
  installConsole(givenHost.log);

  const program = module.default;
  if (program === undefined) {
    throw new Error('The program has no default export.');
  }
  const isPlainFunction = typeof program === 'function';

  const rawInput = JSON.parse(inputJson) ?? undefined;
  let input = rawInput;
  if (isPlainFunction && module.input) {
    input = module.input.parse(rawInput ?? {});
  }

  let givesMany: boolean;
  if (isPlainFunction) {
    givesMany = Object.prototype.toString.call(program) === '[object AsyncGeneratorFunction]';
  } else {
    givesMany = program.type !== 'request';
  }

  const iterator = values(program, input)[Symbol.asyncIterator]();
  return {
    pull: async () => {
      const result = await iterator.next();
      if (result.done) {
        return null;
      }
      return JSON.stringify(result.value);
    },
    many: givesMany,
    schema: declaredSchemaSource(module),
  };
}
