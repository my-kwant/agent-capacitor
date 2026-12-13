import type { z } from 'zod';

// Prints a zod schema as zod source, from the schema itself: how it was
// written or composed doesn't matter. Agents read it, and the sandbox runs the
// same text, so what an agent is shown is what a program gets. Runs in Node
// and, bundled with programs, in QuickJS: no imports beyond the type.
//
// A kind it can't print shows as `z.unknown() /* kind */`, so a gap is visible
// rather than wrong. `.refine` and `.transform` don't print; the host still
// enforces them, as it parses with the real schema.

/** Zod's internal definition of a schema or a check. */
type Def = Record<string, any> & { type: string };

/** Things zod keeps its definition on. */
type HasDef = { _zod: { def: Def } };

function literal(value: unknown): string {
  if (typeof value === 'bigint') {
    return `${value}n`;
  }
  if (value === undefined) {
    return 'undefined';
  }
  return JSON.stringify(value);
}

function objectKey(key: string): string {
  const isIdentifier = /^[A-Za-z_$][\w$]*$/.test(key);
  if (isIdentifier) {
    return key;
  }
  return JSON.stringify(key);
}

function indent(text: string): string {
  return text.replace(/\n/g, '\n  ');
}

function stringFormat(check: Def): string {
  switch (check.format) {
    case 'regex':
      return `.regex(${String(check.pattern)})`;
    case 'starts_with':
      return `.startsWith(${literal(check.prefix)})`;
    case 'ends_with':
      return `.endsWith(${literal(check.suffix)})`;
    case 'includes':
      return `.includes(${literal(check.includes)})`;
    default:
      // email, url, uuid, datetime, lowercase…: each has a method of the same name.
      return `.${check.format}()`;
  }
}

/** How each kind of check prints, as a method call. */
const CHECKS: Record<string, (check: Def) => string> = {
  min_length: (check) => `.min(${check.minimum})`,
  max_length: (check) => `.max(${check.maximum})`,
  length_equals: (check) => `.length(${check.length})`,
  greater_than: (check) => {
    if (check.inclusive) {
      return `.min(${literal(check.value)})`;
    }
    return `.gt(${literal(check.value)})`;
  },
  less_than: (check) => {
    if (check.inclusive) {
      return `.max(${literal(check.value)})`;
    }
    return `.lt(${literal(check.value)})`;
  },
  multiple_of: (check) => `.multipleOf(${literal(check.value)})`,
  number_format: (check) => {
    if (check.format === 'safeint' || check.format === 'int32') {
      return '.int()';
    }
    return '';
  },
  string_format: stringFormat,
};

/** Kinds that print as `z.<kind>()` followed by their checks. */
const PRIMITIVES = new Set(['string', 'number', 'boolean', 'bigint', 'date', 'null', 'undefined', 'any', 'unknown', 'never', 'void', 'nan', 'symbol']);

function printChecks(def: Def): string {
  const checks = (def.checks ?? []) as HasDef[];
  return checks
    .map((check) => {
      const checkDef = check._zod.def;
      const print = CHECKS[checkDef.check];
      if (!print) {
        return '';
      }
      return print(checkDef);
    })
    .join('');
}

function printObject(def: Def): string {
  const shape = def.shape as Record<string, z.ZodType>;
  const fields = Object.entries(shape).map(([key, fieldSchema]) => {
    return `${objectKey(key)}: ${indent(zodSource(fieldSchema))},`;
  });

  let body = '{}';
  if (fields.length > 0) {
    body = `{\n  ${fields.join('\n  ')}\n}`;
  }

  const catchallType = def.catchall?._zod.def.type;
  let suffix = '';
  if (catchallType === 'never') {
    suffix = '.strict()';
  } else if (catchallType === 'unknown') {
    suffix = '.loose()';
  }
  return `z.object(${body})${suffix}`;
}

function printTuple(def: Def): string {
  const items = (def.items as z.ZodType[]).map(zodSource).join(', ');
  if (def.rest) {
    return `z.tuple([${items}], ${zodSource(def.rest)})`;
  }
  return `z.tuple([${items}])`;
}

function printLiteral(def: Def): string {
  const values = def.values as unknown[];
  if (values.length === 1) {
    return `z.literal(${literal(values[0])})`;
  }
  return `z.literal([${values.map(literal).join(', ')}])`;
}

function printWithoutDescription(def: Def): string {
  if (PRIMITIVES.has(def.type)) {
    return `z.${def.type}()${printChecks(def)}`;
  }
  switch (def.type) {
    case 'object':
      return printObject(def);
    case 'array':
      return `z.array(${zodSource(def.element)})${printChecks(def)}`;
    case 'set':
      return `z.set(${zodSource(def.valueType)})${printChecks(def)}`;
    case 'map':
      return `z.map(${zodSource(def.keyType)}, ${zodSource(def.valueType)})`;
    case 'record':
      return `z.record(${zodSource(def.keyType)}, ${zodSource(def.valueType)})`;
    case 'tuple':
      return printTuple(def);
    case 'union':
      return `z.union([${(def.options as z.ZodType[]).map(zodSource).join(', ')}])`;
    case 'intersection':
      return `z.intersection(${zodSource(def.left)}, ${zodSource(def.right)})`;
    case 'enum':
      return `z.enum(${JSON.stringify(Object.values(def.entries))})`;
    case 'literal':
      return printLiteral(def);
    case 'optional':
      return `${zodSource(def.innerType)}.optional()`;
    case 'nullable':
      return `${zodSource(def.innerType)}.nullable()`;
    case 'readonly':
      return `${zodSource(def.innerType)}.readonly()`;
    case 'default':
      return `${zodSource(def.innerType)}.default(${literal(def.defaultValue)})`;
    case 'prefault':
      return `${zodSource(def.innerType)}.prefault(${literal(def.defaultValue)})`;
    case 'catch':
      return zodSource(def.innerType);
    default:
      return `z.unknown() /* ${def.type} */`;
  }
}

export function zodSource(schema: z.ZodType): string {
  const def = (schema as unknown as HasDef)._zod.def;
  const source = printWithoutDescription(def);
  if (schema.description) {
    return `${source}.describe(${JSON.stringify(schema.description)})`;
  }
  return source;
}
