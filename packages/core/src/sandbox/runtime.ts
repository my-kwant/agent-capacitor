// "a-jit" as a program sees it inside QuickJS. Same shapes as define.ts, but
// capabilities are stubs that call out to the host. Bundled with the program
// by esbuild; never runs in Node.
//
// The host hands its functions to `start`, which keeps them in this module's
// scope. Nothing is on globalThis, so a program can't reach or replace them.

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
type Any = {
  type: 'request' | 'stream' | 'event';
  input?: Schema;
  output?: Schema;
  run: (input: unknown, opts: any) => any;
  __cap?: string;
};

const definer =
  (type: Any['type']) =>
  (config: any): Any => ({ effect: 'none', sensitive: false, external: true, ...config, type });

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
export const __cap = (name: string, type: Any['type'], schemas: { input?: Schema; output: Schema }) => {
  const fn =
    type === 'request'
      ? async (input?: unknown) => {
          for await (const value of fromHost(name, input)) return value;
          throw new Error(`caps/${name} ended without giving a value.`);
        }
      : (input?: unknown) => fromHost(name, input);
  return Object.assign(fn, schemas, { type, __cap: name });
};

const never = { aborted: false, addEventListener() {}, removeEventListener() {} };

async function* fromHost(name: string, input: unknown): AsyncGenerator<unknown> {
  if (!host) throw new Error('The program is not running.');
  const { open, next, close } = host;
  const id = await open(name, JSON.stringify(input ?? null));
  try {
    while (true) {
      const json = await next(id);
      if (json === null) return;
      yield JSON.parse(json);
    }
  } finally {
    close(id);
  }
}

async function* local(invokable: Any, raw: unknown): AsyncGenerator<unknown> {
  const input = invokable.input ? invokable.input.parse(raw ?? {}) : undefined;
  const opts = { signal: never };
  const output = invokable.output ?? { parse: (value: unknown) => value };
  if (invokable.type === 'request') {
    yield output.parse(await invokable.run(input, opts));
  } else if (invokable.type === 'stream') {
    for await (const value of invokable.run(input, opts)) yield output.parse(value);
  } else {
    const queue: unknown[] = [];
    let wake: (() => void) | undefined;
    const teardown = await invokable.run(input, {
      ...opts,
      emit: (value: unknown) => {
        queue.push(value);
        wake?.();
      },
    });
    try {
      while (true) {
        while (queue.length) yield output.parse(queue.shift());
        await new Promise<void>((resolve) => (wake = resolve));
      }
    } finally {
      await teardown?.();
    }
  }
}

export const values = (invokable: Any, input?: unknown): AsyncIterable<unknown> =>
  invokable.__cap ? fromHost(invokable.__cap, input) : typeof invokable === 'function' ? plain(invokable, input) : local(invokable, input);

/** A program that is a plain function: an async function gives one value, an async generator many. */
async function* plain(fn: (input: unknown) => unknown, input: unknown): AsyncGenerator<unknown> {
  const result = fn(input) as any;
  if (result && typeof result[Symbol.asyncIterator] === 'function') yield* result;
  else yield await result;
}

/** Waits `ms` milliseconds (at most 60 s). QuickJS has no setTimeout. */
export const sleep = (ms: number): Promise<void> => {
  if (!host) throw new Error('The program is not running.');
  return host.sleep(ms);
};

export async function call(invokable: Any, input?: unknown): Promise<unknown> {
  for await (const value of values(invokable, input)) return value;
  throw new Error('It ended without giving a value.');
}

/**
 * Called once by the host with the program's module. Gives a puller: each
 * `pull()` resolves to the program's next value as JSON, or null when it ends.
 * The default export is a plain function or one made with request/stream/event;
 * an `input` export, if any, parses the input first. Also says whether the
 * program gives many values, and the schemas it declares, as zod source.
 */
export function start(module: { default: Any; input?: Schema; output?: Schema }, given: Host, input: string) {
  if (host) throw new Error('Already started.');
  host = given;
  const { log } = given;
  const show = (args: unknown[]) =>
    log(args.map((a) => (typeof a === 'string' ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(' '));
  // QuickJS has no console; this one prints on the user's screen.
  (globalThis as any).console = { log: (...a: unknown[]) => show(a), info: (...a: unknown[]) => show(a), warn: (...a: unknown[]) => show(a), error: (...a: unknown[]) => show(a) };
  const program = module.default;
  if (program === undefined) throw new Error('The program has no default export.');
  const raw = JSON.parse(input) ?? undefined;
  const parsed = typeof program === 'function' && module.input ? module.input.parse(raw ?? {}) : raw;
  const iterator = values(program, parsed)[Symbol.asyncIterator]();
  const many =
    typeof program === 'function' ? Object.prototype.toString.call(program) === '[object AsyncGeneratorFunction]' : program.type !== 'request';
  const declared = typeof program === 'function' ? { input: module.input, output: module.output } : { input: program.input, output: program.output };
  const schema = (['input', 'output'] as const)
    .filter((k) => declared[k] && '_zod' in declared[k])
    .map((k) => `${k}: ${zodSource(declared[k] as never)}`)
    .join('\n');
  return {
    pull: async () => {
      const result = await iterator.next();
      return result.done ? null : JSON.stringify(result.value);
    },
    many,
    schema: schema || null,
  };
}
