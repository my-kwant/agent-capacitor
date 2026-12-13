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
};

export type Schemas = { input?: string; output?: string };

/** Loads /caps/<group>/<name>.ts. Files starting with "_" are helpers. */
export async function loadCaps(dir: string): Promise<Map<string, Capability>> {
  const caps = new Map<string, Capability>();
  for (const group of (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
    for (const file of (await readdir(join(dir, group))).filter((f) => /^[a-z][\w-]*\.ts$/.test(f)).sort()) {
      const path = join(dir, group, file);
      const name = `${group}/${file.replace(/\.ts$/, '')}`;
      try {
        const { default: invokable } = (await import(pathToFileURL(path).href)) as { default: Invokable };
        if (!invokable?.description || !isZod(invokable.output)) throw new Error('a capability needs a description and an output schema');
        const schemas: Schemas = { ...(invokable.input ? { input: zodSource(invokable.input) } : {}), output: zodSource(invokable.output) };
        caps.set(name, { name, group, invokable, schemas, schemaSource: joinSchemas(schemas) });
      } catch (err) {
        console.error(`Skipped ${name}: ${err instanceof Error ? err.message : err}`);
      }
    }
  }
  return caps;
}

const isZod = (schema: unknown): schema is z.ZodType => typeof schema === 'object' && schema !== null && '_zod' in schema;

const joinSchemas = ({ input, output }: Schemas) => [...(input ? [`input: ${input}`] : []), ...(output ? [`output: ${output}`] : [])].join('\n');

/**
 * The module a program gets for `import x from "caps/<group>/<name>"` inside
 * the sandbox: a function that calls the host (async for a request, an async
 * generator for a stream or event), carrying the capability's zod schemas, from
 * the same source the agent reads, so a program can reuse them (`x.output`,
 * `z.array(x.output)`).
 */
export const capModule = (name: string, { input, output }: Schemas, type: 'request' | 'stream' | 'event') =>
  `import { z } from 'zod';
import { __cap } from 'a-jit';
export default __cap(${JSON.stringify(name)}, ${JSON.stringify(type)}, { ${input ? `input: ${input}, ` : ''}output: ${output ?? 'z.unknown()'} });`;
