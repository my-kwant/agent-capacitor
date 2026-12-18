import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join, sep } from 'node:path';
import * as esbuild from 'esbuild';
import type { CatalogueEntry, Schemas } from '../capability/catalogue.ts';
import type { Gives } from '../capability/define.ts';
import { capabilityRefText } from '../capability/target.ts';
import { importRefusal, programsAmong, type ImportRule } from './imports.ts';

const HERE = import.meta.dirname;
const RUNTIME = join(HERE, 'sandbox', 'runtime.ts');
const require = createRequire(import.meta.url);
/** The node_modules that holds zod and rxjs. */
const MODULES = dirname(dirname(require.resolve('zod/package.json')));

/** A script for the sandbox. `capabilities`: every one it imports. `sources`: each program in it as it was built, by name. */
export type Script = { script: string; capabilities: string[]; sources: Record<string, string> };

/** `programs`: every program in the home it read, imports included. `error` can quote any of them. */
export type Built = { programs: string[] } & (({ ok: true } & Script) | { ok: false; error: string });

/** Bundles a saved program with the sandbox runtime into one script for QuickJS. Throws only if esbuild itself fails. */
export async function bundleProgram(home: string, name: string, caps: ReadonlyMap<string, CatalogueEntry>): Promise<Built> {
	const entry = join(home, `${name}.ts`);
	const rule: ImportRule = { kind: 'program', home };
	const filesRead = [entry];
	const capabilities = new Set<string>();
	const sources: Record<string, string> = {};

	const plugin: esbuild.Plugin = {
		name: 'a-jit',
		setup(build) {
			build.onResolve({ filter: /^a-jit$/ }, () => {
				return { path: RUNTIME };
			});

			build.onResolve({ filter: /^caps\// }, (args) => {
				const capName = args.path.replace(/^caps\//, '').replace(/\.(ts|js)$/, '');
				return { path: capName, namespace: 'cap' };
			});

			build.onLoad({ filter: /.*/, namespace: 'cap' }, (args) => {
				const capName = args.path;
				capabilities.add(capName);
				const cap = caps.get(capName);
				// An unknown or ungranted capability still loads; the host refuses it when the program calls it.
				const contents = capModule(capName, cap?.schemas ?? {}, cap?.gives ?? 'one', cap?.projections ?? {});
				return { contents, resolveDir: HERE, loader: 'js' };
			});

			build.onLoad({ filter: /.*/, namespace: 'file' }, async (args) => {
				filesRead.push(args.path);
				if (dirname(args.path) !== home) {
					// esbuild loads it as usual.
					return undefined;
				}
				// Read here, so the source shown to the user is the one that was built.
				const contents = await readFile(args.path, 'utf8');
				sources[basename(args.path, '.ts')] = contents;
				return { contents, loader: 'ts' };
			});

			// Without this, a relative path could bundle any file on disk, with no policy check and no labels.
			build.onResolve({ filter: /.*/ }, (args) => {
				const importedByProgram = args.importer.startsWith(home + sep);
				if (!importedByProgram) {
					// zod's and the runtime's own imports.
					return undefined;
				}
				const reason = importRefusal(args.path, dirname(args.importer), rule);
				if (reason) {
					return { errors: [{ text: reason }] };
				}
				return undefined;
			});
		},
	};
	const options: esbuild.BuildOptions = {
		stdin: {
			// These exports are what the host gets back from evaluating the bundle.
			contents: `export { start, schemasOf, outputJsonSchemaOf } from 'a-jit'; import { installTimers } from 'a-jit'; installTimers(); import * as program from ${JSON.stringify(entry)}; export { program };`,
			resolveDir: HERE,
			loader: 'ts',
		},
		bundle: true,
		// CommonJS, so the host can wrap the bundle in a function that returns its exports.
		format: 'cjs',
		platform: 'neutral',
		mainFields: ['module', 'main'],
		target: 'es2020',
		nodePaths: [MODULES],
		// Otherwise esbuild takes settings from whatever tsconfig.json is above the home. With none, an import used only for types is dropped.
		tsconfigRaw: {},
		plugins: [plugin],
		logLevel: 'silent',
	};
	try {
		const result = await esbuild.build({ ...options, write: false });
		return { ok: true, script: result.outputFiles[0]!.text, capabilities: [...capabilities].sort(), sources, programs: programsAmong(filesRead, home) };
	} catch (error) {
		// esbuild's message for a refused import is the rule's own.
		const messages = (error as { errors?: { text: string }[] }).errors ?? [];
		if (messages.length > 0) {
			return { ok: false, error: messages.map((message) => message.text).join('\n'), programs: programsAmong(filesRead, home) };
		}
		throw error;
	}
}

/** What a capability import becomes. Its schemas are the text the agent read, so a program can reuse them. */
function capModule(name: string, schemas: Schemas, gives: Gives, projections: CatalogueEntry['projections'] = {}): string {
	const input = schemas.input ? `input: ${schemas.input}, ` : '';
	const output = schemas.output ? `output: ${schemas.output}` : '';
	const lines = [`import { z } from 'zod';`, `import { __cap } from 'a-jit';`];
	lines.push(`export default __cap(${JSON.stringify(name)}, ${JSON.stringify(gives)}, { ${input}${output} });`);
	for (const [projectionName, projection] of Object.entries(projections)) {
		const target = JSON.stringify(capabilityRefText({ cap: name, projection: projectionName }));
		lines.push(`export const ${projectionName} = __cap(${target}, ${JSON.stringify(gives)}, { ${input}output: ${projection.output} });`);
	}
	return lines.join('\n');
}
