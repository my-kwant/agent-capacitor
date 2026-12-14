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
	/** Whether it gives many values: its `gives` is "many". */
	many: boolean;
	/** Its projections by name, each printed as programs see it. */
	projections: Record<string, ProjectionInfo>;
};

export type Schemas = { input?: string; output?: string };

/** A projection as the runtime and prompt see it. */
export type ProjectionInfo = {
	description: string;
	/** Its output schema as zod source. */
	output: string;
	/** Its own, or the capability's when it doesn't say. */
	sensitive: boolean;
};

/** A projection is a named export in a program: a plain identifier, never "default". */
const PROJECTION_NAME = /^[A-Za-z_$][\w$]*$/;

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

async function loadCap(path: string, name: string, group: string): Promise<Capability> {
	const module = (await import(pathToFileURL(path).href)) as { default: Invokable };
	const invokable = module.default;
	if (!invokable?.description || !isZod(invokable.output)) {
		throw new Error('a capability needs a description and an output schema');
	}
	if (invokable.gives !== 'one' && invokable.gives !== 'many') {
		throw new Error('a capability needs gives: "one" (run returns a promise) or "many" (run returns an async iterable)');
	}

	const schemas: Schemas = { output: zodSource(invokable.output) };
	if (invokable.input) {
		schemas.input = zodSource(invokable.input);
	}
	const projections = projectionsOf(invokable);
	return { name, group, invokable, schemas, schemaSource: joinSchemas(schemas), many: invokable.gives === 'many', projections };
}

/** Checks each projection and prints its schema. Throws on one a program couldn't import. */
function projectionsOf(invokable: Invokable): Record<string, ProjectionInfo> {
	const infos: Record<string, ProjectionInfo> = {};
	for (const [projectionName, projection] of Object.entries(invokable.projections ?? {})) {
		if (!PROJECTION_NAME.test(projectionName) || projectionName === 'default') {
			throw new Error(`projection "${projectionName}" needs a name a program can import: letters, digits and _, not "default"`);
		}
		if (!isZod(projection.output) || typeof projection.transform !== 'function') {
			throw new Error(`projection "${projectionName}" needs an output schema and a transform`);
		}
		infos[projectionName] = {
			description: projection.description,
			output: zodSource(projection.output),
			sensitive: projection.sensitive ?? invokable.sensitive,
		};
	}
	return infos;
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
export function capModule(name: string, schemas: Schemas, many: boolean, projections: Record<string, ProjectionInfo> = {}, withDefault = true): string {
	const input = schemas.input ? `input: ${schemas.input}, ` : '';
	const lines = [`import { z } from 'zod';`, `import { __cap } from 'a-jit';`];
	if (withDefault) {
		lines.push(`export default __cap(${JSON.stringify(name)}, ${many}, { ${input}output: ${schemas.output ?? 'z.unknown()'} });`);
	}
	// Each projection is the capability's run, seen through it: the host opens "<name>#<projection>".
	for (const [projectionName, projection] of Object.entries(projections)) {
		const target = JSON.stringify(projectionTarget(name, projectionName));
		lines.push(`export const ${projectionName} = __cap(${target}, ${many}, { ${input}output: ${projection.output} });`);
	}
	return lines.join('\n');
}

/** How a program's call names a projection to the host: "<group>/<name>#<projection>". */
export function projectionTarget(capName: string, projectionName: string): string {
	return `${capName}#${projectionName}`;
}
