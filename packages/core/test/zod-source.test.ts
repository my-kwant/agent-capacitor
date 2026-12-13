import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { z } from 'zod';
import { loadCaps } from '../src/registry.ts';
import { zodSource } from '../src/zod-source.ts';

const Item = z.object({ id: z.number().int().min(1), tags: z.array(z.string()).max(3) });
const SCHEMA = z.object({
  query: z.string().min(1).max(400).describe('What to look for'),
  count: z.number().int().min(1).max(50).default(10),
  kind: z.enum(['day', 'week']).optional(),
  type: z.literal('news'),
  'page-age': z.string().nullable(),
  items: z.array(Item),
  pair: z.tuple([z.string(), z.boolean()]),
  either: z.union([z.string().email(), z.number().gt(0)]),
  extra: z.record(z.string(), z.number()),
});

test('a schema prints as zod that builds the same schema', () => {
  const source = zodSource(SCHEMA);
  const rebuilt = new Function('z', `return ${source};`)(z) as z.ZodType;
  assert.equal(zodSource(rebuilt), source);
  const value = { query: 'q', type: 'news', 'page-age': null, items: [{ id: 1, tags: [] }], pair: ['a', true], either: 'a@b.co', extra: {} };
  assert.deepEqual(rebuilt.parse(value), SCHEMA.parse(value));
  assert.match(source, /query: z\.string\(\)\.min\(1\)\.max\(400\)\.describe\("What to look for"\)/);
  assert.match(source, /count: z\.number\(\)\.int\(\)\.min\(1\)\.max\(50\)\.default\(10\)/);
  assert.match(source, /"page-age": z\.string\(\)\.nullable\(\)/);
});

test('a kind it cannot print says so', () => {
  assert.equal(zodSource(z.lazy(() => z.string())), 'z.unknown() /* lazy */');
});

test('capabilities load however their schemas are written', async () => {
  const dir = await mkdtemp(join(import.meta.dirname, '.tmp-caps-'));
  try {
    await mkdir(join(dir, 'g'));
    await writeFile(
      join(dir, 'g', 'named.ts'),
      `import { z } from 'zod';\nimport { capability } from '../../../src/define.ts';\nconst Row = z.object({ n: z.number() })\nexport const Out = z.array(Row)\nexport default capability({ description: 'd', output: Out, gives: 'one', run: async () => [] });\n`,
    );
    const caps = await loadCaps(dir);
    assert.equal(caps.get('g/named')?.schemaSource, 'output: z.array(z.object({\n  n: z.number(),\n}))');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
