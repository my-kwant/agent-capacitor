import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { z } from 'zod';
import { BUILT_IN_GROUP, BUILT_INS } from './built-ins.ts';
import type { Capability, Gives } from './define.ts';
import { zodSource } from './zod-source.ts';

/** A loaded capability. Schemas are zod source, printed from the schemas themselves. */
export type CatalogueEntry = {
	/** "<group>/<name>" */
	name: string;
	group: string;
	capability: Capability;
	gives: Gives;
	/** `schemas` as one text. */
	schemaSource: string;
	schemas: Schemas;
	/** By name. `sensitive` is the capability's own where the projection doesn't say. */
	projections: Record<string, { description: string; output: string; sensitive: boolean }>;
};

export type Schemas = { input?: string; output?: string };

/** A program imports a projection by name, so it must be an identifier. */
const PROJECTION_NAME = /^[A-Za-z_$][\w$]*$/;

/** "_"-prefixed helpers and .mock.ts files don't match. */
export const CAP_FILE = /^[a-z][\w-]*\.ts$/;

/** Comes with a-jit, so every agent reaches it and no group gives it. */
export function isBuiltIn(cap: CatalogueEntry): boolean {
	return cap.group === BUILT_IN_GROUP;
}

/** The groups an agent can be given. */
export function grantableGroups(caps: ReadonlyMap<string, CatalogueEntry>): string[] {
	const developers = [...caps.values()].filter((cap) => !isBuiltIn(cap));
	return [...new Set(developers.map((cap) => cap.group))];
}

/** The built-ins, and `<capsDir>/<group>/<name>.ts`. One that fails to load is reported and skipped. */
export async function loadCaps(capsDir: string): Promise<Map<string, CatalogueEntry>> {
	const caps = new Map<string, CatalogueEntry>();
	for (const [shortName, capability] of Object.entries(BUILT_INS)) {
		const name = `${BUILT_IN_GROUP}/${shortName}`;
		caps.set(name, entryOf(capability, name, BUILT_IN_GROUP));
	}

	const entries = await readdir(capsDir, { withFileTypes: true });
	const groups = entries
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.sort();

	for (const group of groups) {
		if (group === BUILT_IN_GROUP) {
			console.error(`Skipped the group ${group}: that name is taken by what comes with a-jit.`);
			continue;
		}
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
	return entryOf(module.default, name, group);
}

/** Checks what a capability's file exported. Throws if it can't be used. */
function entryOf(capability: Capability, name: string, group: string): CatalogueEntry {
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

export function joinSchemas(schemas: Schemas): string {
	const lines: string[] = [];
	if (schemas.input) {
		lines.push(`input: ${schemas.input}`);
	}
	if (schemas.output) {
		lines.push(`output: ${schemas.output}`);
	}
	return lines.join('\n');
}
