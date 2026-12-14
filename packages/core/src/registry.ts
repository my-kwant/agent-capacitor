import { readdir } from 'node:fs/promises';
import type { Subject } from './policy.ts';
import { capabilityRefText, parseCapabilityRef } from './target.ts';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { z } from 'zod';
import type { Capability, Gives } from './define.ts';
import { zodSource } from './zod-source.ts';

/** A loaded capability: what its file exports, with its name, group and printed schemas. */
export type CatalogueEntry = {
	/** "<group>/<name>", e.g. "nas/telemetry". */
	name: string;
	group: string;
	/** What the developer wrote, defaults filled in. */
	capability: Capability;
	/** One value, many or none: the capability's own `gives`. */
	gives: Gives;
	/** Its input and output as zod source, printed from the schemas themselves. */
	schemaSource: string;
	/** The same, as parts. One that gives none has no output. */
	schemas: Schemas;
	/**
	 * Its projections by name, each as programs and the prompt see it: its
	 * output schema as zod source, and whether it is sensitive, which is its
	 * own setting or the capability's when it doesn't say.
	 */
	projections: Record<string, { description: string; output: string; sensitive: boolean }>;
};

export type Schemas = { input?: string; output?: string };

/** A projection is a named export in a program: a plain identifier, never "default". */
const PROJECTION_NAME = /^[A-Za-z_$][\w$]*$/;

/** A capability's file name; "_"-prefixed helpers and .mock.ts files don't match. */
const CAP_FILE = /^[a-z][\w-]*\.ts$/;

/** Loads /caps/<group>/<name>.ts. Files starting with "_" are helpers. */
export async function loadCaps(capsDir: string): Promise<Map<string, CatalogueEntry>> {
	const caps = new Map<string, CatalogueEntry>();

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

async function loadCap(path: string, name: string, group: string): Promise<CatalogueEntry> {
	const module = (await import(pathToFileURL(path).href)) as { default: Capability };
	const capability = module.default;
	if (!capability?.description) {
		throw new Error('a capability needs a description');
	}
	const { gives } = capability;
	if (gives !== 'one' && gives !== 'many' && gives !== 'none') {
		throw new Error('a capability is made with request (gives one value), stream (many) or action (none)');
	}
	if (gives === 'none') {
		if (capability.output !== undefined || Object.keys(capability.projections ?? {}).length > 0) {
			throw new Error('an action gives nothing, so it has no output and no projections');
		}
	} else if (!isZod(capability.output)) {
		throw new Error('a capability that gives values needs an output schema');
	}

	const schemas: Schemas = {};
	if (capability.input) {
		schemas.input = zodSource(capability.input);
	}
	if (capability.output) {
		schemas.output = zodSource(capability.output);
	}
	return { name, group, capability, gives, schemas, schemaSource: joinSchemas(schemas), projections: projectionsOf(capability) };
}

/** Checks each projection and prints its schema. Throws on one a program couldn't import. */
function projectionsOf(capability: Capability): CatalogueEntry['projections'] {
	const infos: CatalogueEntry['projections'] = {};
	for (const [projectionName, projection] of Object.entries(capability.projections ?? {})) {
		if (!PROJECTION_NAME.test(projectionName) || projectionName === 'default') {
			throw new Error(`projection "${projectionName}" needs a name a program can import: letters, digits and _, not "default"`);
		}
		if (!isZod(projection.output) || typeof projection.transform !== 'function') {
			throw new Error(`projection "${projectionName}" needs an output schema and a transform`);
		}
		infos[projectionName] = {
			description: projection.description,
			output: zodSource(projection.output),
			sensitive: projection.sensitive ?? capability.sensitive,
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
 * the sandbox: a function that calls the host (async for one value or none,
 * an async generator for many), carrying the capability's zod schemas, from
 * the same source the agent reads, so a program can reuse them (`x.output`,
 * `z.array(x.output)`).
 */
export function capModule(name: string, schemas: Schemas, gives: Gives, projections: CatalogueEntry['projections'] = {}): string {
	const input = schemas.input ? `input: ${schemas.input}, ` : '';
	const output = schemas.output ? `output: ${schemas.output}` : '';
	const lines = [`import { z } from 'zod';`, `import { __cap } from 'a-jit';`];
	lines.push(`export default __cap(${JSON.stringify(name)}, ${JSON.stringify(gives)}, { ${input}${output} });`);
	// Each projection is the capability's run, seen through it: the host opens "<name>#<projection>".
	for (const [projectionName, projection] of Object.entries(projections)) {
		const target = JSON.stringify(capabilityRefText({ cap: name, projection: projectionName }));
		lines.push(`export const ${projectionName} = __cap(${target}, ${JSON.stringify(gives)}, { ${input}output: ${projection.output} });`);
	}
	return lines.join('\n');
}

/**
 * A capability, or a projection of it ("<cap>#<projection>"), as the policy
 * sees it. Undefined for a name the catalogue doesn't hold.
 */
export function subjectOf(caps: ReadonlyMap<string, CatalogueEntry>, name: string): Subject | undefined {
	const { cap: capName, projection } = parseCapabilityRef(name);
	const cap = caps.get(capName);
	if (!cap) {
		return undefined;
	}
	const { effect, approval } = cap.capability;
	const sensitive = projection === undefined ? cap.capability.sensitive : cap.projections[projection]?.sensitive;
	if (sensitive === undefined) {
		return undefined;
	}
	return { name, sensitive, effect, approval };
}
