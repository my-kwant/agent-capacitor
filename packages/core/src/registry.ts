import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Invokable } from './define.ts';

export type Capability = {
  /** "<group>/<name>", e.g. "nas/telemetry". */
  name: string;
  group: string;
  invokable: Invokable;
  /** The zod source of its input and output, as the developer wrote it. */
  schemaSource: string;
  /** The same, as parts: declarations they use, and each expression. */
  schemas: Schemas;
};

export type Schemas = { declarations: string[]; input?: string; output?: string };

/** Loads /caps/<group>/<name>.ts. Files starting with "_" are helpers. */
export async function loadCaps(dir: string): Promise<Map<string, Capability>> {
  const caps = new Map<string, Capability>();
  for (const group of (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
    for (const file of (await readdir(join(dir, group))).filter((f) => /^[a-z][\w-]*\.ts$/.test(f)).sort()) {
      const path = join(dir, group, file);
      const name = `${group}/${file.replace(/\.ts$/, '')}`;
      try {
        const { default: invokable } = (await import(pathToFileURL(path).href)) as { default: Invokable };
        const schemas = schemaParts(await readFile(path, 'utf8'));
        if (!invokable.description || !schemas.output) throw new Error('a capability needs a description and an output schema');
        caps.set(name, { name, group, invokable, schemas, schemaSource: joinSchemas(schemas) });
      } catch (err) {
        console.error(`Skipped ${name}: ${err instanceof Error ? err.message : err}`);
      }
    }
  }
  return caps;
}

/**
 * Slices `input:` and `output:` out of the default export, plus top-level
 * declarations they mention, so the agent reads the zod the developer wrote.
 * A text scan, not a parser: TypeScript 7 has no compiler API in JS yet.
 */
export const extractSchemas = (source: string): string => joinSchemas(schemaParts(source));

const joinSchemas = ({ declarations, input, output }: Schemas) =>
  [...declarations, ...(input ? [`input: ${input}`] : []), ...(output ? [`output: ${output}`] : [])].join('\n');

/**
 * The module a program gets for `import x from "caps/<group>/<name>"` inside
 * the sandbox: a function that calls the host (async for a request, an async
 * generator for a stream or event), carrying the capability's real zod schemas
 * so a program can reuse them (`x.output`, `z.array(x.output)`).
 */
export const capModule = (name: string, { declarations, input, output }: Schemas, type: 'request' | 'stream' | 'event') =>
  `import { z } from 'zod';
import { __cap } from 'a-jit';
${declarations.join('\n')}
export default __cap(${JSON.stringify(name)}, ${JSON.stringify(type)}, { ${input ? `input: ${input}, ` : ''}output: ${output ?? 'z.unknown()'} });`;

function schemaParts(source: string): Schemas {
  const start = source.indexOf('export default');
  if (start < 0) return { declarations: [] };
  const body = source.slice(start);
  const found: { input?: string; output?: string } = {};
  for (const key of ['input', 'output'] as const) {
    const match = new RegExp(`\\n\\s*${key}:\\s*`).exec(body);
    if (!match) continue;
    const from = match.index + match[0].length;
    found[key] = body.slice(from, endOfExpression(body, from)).trim();
  }
  const used = `${found.input ?? ''}\n${found.output ?? ''}`;
  const declarations = [...source.slice(0, start).matchAll(/^const (\w+) = z[\s\S]*?;\s*$/gm)]
    .filter((m) => new RegExp(`\\b${m[1]}\\b`).test(used))
    .map((m) => m[0].trim());
  return { declarations, ...found };
}

/** Index of the comma or brace that ends the expression starting at `from`. */
function endOfExpression(text: string, from: number): number {
  let depth = 0;
  let quote: string | undefined;
  for (let i = from; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = undefined;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '/' && text[i + 1] === '/') i = text.indexOf('\n', i) - 1;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) {
      if (depth === 0) return i;
      depth--;
    } else if (c === ',' && depth === 0) return i;
  }
  return text.length;
}
