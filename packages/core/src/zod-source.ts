import type { z } from 'zod';

// Prints a zod schema as zod source, from the schema itself: how it was
// written or composed doesn't matter. Agents read it, and the sandbox runs the
// same text, so what an agent is shown is what a program gets. Runs in Node
// and, bundled with programs, in QuickJS: no imports beyond the type.
//
// A kind it can't print shows as `z.unknown() /* kind */`, so a gap is visible
// rather than wrong. `.refine` and `.transform` don't print; the host still
// enforces them, as it parses with the real schema.

type Def = Record<string, any> & { type: string };

const lit = (v: unknown) => (typeof v === 'bigint' ? `${v}n` : v === undefined ? 'undefined' : JSON.stringify(v));
const key = (k: string) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k));
const indent = (text: string) => text.replace(/\n/g, '\n  ');

const CHECKS: Record<string, (c: Def) => string> = {
  min_length: (c) => `.min(${c.minimum})`,
  max_length: (c) => `.max(${c.maximum})`,
  length_equals: (c) => `.length(${c.length})`,
  greater_than: (c) => (c.inclusive ? `.min(${lit(c.value)})` : `.gt(${lit(c.value)})`),
  less_than: (c) => (c.inclusive ? `.max(${lit(c.value)})` : `.lt(${lit(c.value)})`),
  multiple_of: (c) => `.multipleOf(${lit(c.value)})`,
  number_format: (c) => (c.format === 'safeint' || c.format === 'int32' ? '.int()' : ''),
  string_format: (c) => {
    switch (c.format) {
      case 'regex': return `.regex(${String(c.pattern)})`;
      case 'starts_with': return `.startsWith(${lit(c.prefix)})`;
      case 'ends_with': return `.endsWith(${lit(c.suffix)})`;
      case 'includes': return `.includes(${lit(c.includes)})`;
      // email, url, uuid, datetime, lowercase…: each has a method of the same name.
      default: return `.${c.format}()`;
    }
  },
};

export function zodSource(schema: z.ZodType): string {
  const def = (schema as unknown as { _zod: { def: Def } })._zod.def;
  const checks = ((def.checks ?? []) as { _zod: { def: Def } }[]).map((c) => CHECKS[c._zod.def.check]?.(c._zod.def) ?? '').join('');
  let out: string;
  switch (def.type) {
    case 'string': case 'number': case 'boolean': case 'bigint': case 'date': case 'null': case 'undefined':
    case 'any': case 'unknown': case 'never': case 'void': case 'nan': case 'symbol':
      out = `z.${def.type}()${checks}`;
      break;
    case 'object': {
      const fields = Object.entries(def.shape as Record<string, z.ZodType>).map(([k, v]) => `${key(k)}: ${indent(zodSource(v))},`);
      const rest = def.catchall?._zod.def.type;
      out = `z.object(${fields.length ? `{\n  ${fields.join('\n  ')}\n}` : '{}'})${rest === 'never' ? '.strict()' : rest === 'unknown' ? '.loose()' : ''}`;
      break;
    }
    case 'array': out = `z.array(${zodSource(def.element)})${checks}`; break;
    case 'set': out = `z.set(${zodSource(def.valueType)})${checks}`; break;
    case 'map': out = `z.map(${zodSource(def.keyType)}, ${zodSource(def.valueType)})`; break;
    case 'record': out = `z.record(${zodSource(def.keyType)}, ${zodSource(def.valueType)})`; break;
    case 'tuple': out = `z.tuple([${(def.items as z.ZodType[]).map(zodSource).join(', ')}]${def.rest ? `, ${zodSource(def.rest)}` : ''})`; break;
    case 'union': out = `z.union([${(def.options as z.ZodType[]).map(zodSource).join(', ')}])`; break;
    case 'intersection': out = `z.intersection(${zodSource(def.left)}, ${zodSource(def.right)})`; break;
    case 'enum': out = `z.enum(${JSON.stringify(Object.values(def.entries))})`; break;
    case 'literal': out = def.values.length === 1 ? `z.literal(${lit(def.values[0])})` : `z.literal([${def.values.map(lit).join(', ')}])`; break;
    case 'optional': out = `${zodSource(def.innerType)}.optional()`; break;
    case 'nullable': out = `${zodSource(def.innerType)}.nullable()`; break;
    case 'readonly': out = `${zodSource(def.innerType)}.readonly()`; break;
    case 'default': out = `${zodSource(def.innerType)}.default(${lit(def.defaultValue)})`; break;
    case 'prefault': out = `${zodSource(def.innerType)}.prefault(${lit(def.defaultValue)})`; break;
    case 'catch': out = zodSource(def.innerType); break;
    default: out = `z.unknown() /* ${def.type} */`;
  }
  return schema.description ? `${out}.describe(${JSON.stringify(schema.description)})` : out;
}
