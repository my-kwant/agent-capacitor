import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { z } from 'zod';
import type { Invokable } from './define.ts';
import { zodSource } from './zod-source.ts';

export type Capability = {
  /** "<group>/<name>", e.g. "nas/telemetry". */
  name: string;
  group: string;
  invokable: Invokable;
  /** Its input and output as zod source, printed from the schemas themselves. */
  schemaSource: string;
  /** The same, as parts. */
  schemas: Schemas;
  /** Whether it gives many values: see `givesMany`. */
  many: boolean;
};

export type Schemas = { input?: string; output?: string };

/** A capability's file name; "_"-prefixed helpers and .mock.ts files don't match. */
const CAP_FILE = /^[a-z][\w-]*\.ts$/;

/** Loads /caps/<group>/<name>.ts. Files starting with "_" are helpers. */
export async function loadCaps(capsDir: string): Promise<Map<string, Capability>> {
  const caps = new Map<string, Capability>();

  const entries = await readdir(capsDir, { withFileTypes: true });
  const groups = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  for (const group of groups) {
    const groupFiles = await readdir(join(capsDir, group));
    const capFiles = groupFiles.filter((file) => CAP_FILE.test(file)).sort();

    for (const capFile of capFiles) {
      const path = join(capsDir, group, capFile);
      const name = `${group}/${capFile.replace(/\.ts$/, '')}`;
      try {
        const cap = await loadCap(path, name, group);
        caps.set(name, cap);
      } catch (err) {
        const reason = err instanceof Error ? err.message : err;
        console.error(`Skipped ${name}: ${reason}`);
      }
    }
  }
  return caps;
}

/**
 * Whether a capability gives many values, from its `run` function, before
 * it runs: the listing and time limits need it then. An async function always
 * returns a promise, so it gives one value; an async generator function gives
 * many. Any other function must return an async iterable, such as Node's
 * `on(emitter, name, { signal })`, so it gives many too; the runtime fails a run that returns anything else.
 */
export function givesMany(run: unknown): boolean {
  return Object.prototype.toString.call(run) !== '[object AsyncFunction]';
}

async function loadCap(path: string, name: string, group: string): Promise<Capability> {
  const module = (await import(pathToFileURL(path).href)) as { default: Invokable };
  const invokable = module.default;
  if (!invokable?.description || !isZod(invokable.output)) {
    throw new Error('a capability needs a description and an output schema');
  }

  const schemas: Schemas = { output: zodSource(invokable.output) };
  if (invokable.input) {
    schemas.input = zodSource(invokable.input);
  }
  return { name, group, invokable, schemas, schemaSource: joinSchemas(schemas), many: givesMany(invokable.run) };
}

function isZod(schema: unknown): schema is z.ZodType {
  return typeof schema === 'object' && schema !== null && '_zod' in schema;
}

function joinSchemas(schemas: Schemas): string {
  const lines: string[] = [];
  if (schemas.input) {
    lines.push(`input: ${schemas.input}`);
  }
  if (schemas.output) {
    lines.push(`output: ${schemas.output}`);
  }
  return lines.join('\n');
}

/**
 * The module a program gets for `import x from "caps/<group>/<name>"` inside
 * the sandbox: a function that calls the host (async for one value, an async
 * generator for many), carrying the capability's zod schemas, from
 * the same source the agent reads, so a program can reuse them (`x.output`,
 * `z.array(x.output)`).
 */
export function capModule(name: string, schemas: Schemas, many: boolean): string {
  const fields: string[] = [];
  if (schemas.input) {
    fields.push(`input: ${schemas.input}`);
  }
  fields.push(`output: ${schemas.output ?? 'z.unknown()'}`);

  return `import { z } from 'zod';
import { __cap } from 'a-jit';
export default __cap(${JSON.stringify(name)}, ${many}, { ${fields.join(', ')} });`;
}
