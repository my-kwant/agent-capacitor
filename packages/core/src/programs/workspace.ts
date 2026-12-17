import { mkdir, readdir, realpath, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BUILT_IN_GROUP } from '../capability/built-ins.ts';
import { CAP_FILE } from '../capability/catalogue.ts';

// An agent's home, set up so tsc sees only what its groups reach.

/** The types programs import as "a-jit". */
export const DEFINE = fileURLToPath(new URL('../capability/define.ts', import.meta.url));

/** The files of the capabilities that come with a-jit, which their stubs import. */
export const BUILT_IN_FOLDER = fileURLToPath(new URL('../capability/built-in', import.meta.url));

/** Where capabilities are loaded from and where agent homes are written. */
export type Dirs = { caps: string; homes: string };

/** Whose programs: the name decides the home, the groups what may be imported. */
export type ProgramsOwner = { readonly name: string; readonly groups: readonly string[] };

export type Workspace = { home: string; caps: string; groups: readonly string[] };

/** Creates the home if needed. Its path has symbolic links resolved, as tsc reports it. */
export async function openWorkspace(dirs: Dirs, owner: ProgramsOwner): Promise<Workspace> {
	const home = join(dirs.homes, owner.name);
	await mkdir(home, { recursive: true });
	return { home: await realpath(home), caps: dirs.caps, groups: owner.groups };
}

/** Writes `tsconfig.<name>.json`, which checks `files` and whatever they import. */
export async function writeTsconfig(workspace: Workspace, name: string, files: string[], options: object = {}) {
	const { home } = workspace;
	const definePath = relative(home, DEFINE);
	const paths: Record<string, string[]> = { 'a-jit': [definePath] };
	const groupFolders = new Map(workspace.groups.map((group) => [group, join(workspace.caps, group)]));
	groupFolders.set(BUILT_IN_GROUP, BUILT_IN_FOLDER);
	for (const [group, folder] of groupFolders) {
		await writeCapStubs(home, group, folder);
		paths[`caps/${group}/*`] = [`./.caps/${group}/*`];
	}
	const config = {
		compilerOptions: {
			target: 'ES2022',
			module: 'preserve',
			moduleResolution: 'bundler',
			// Without noImplicitAny, `[]` is never[], which models trip over more than untyped parameters.
			strict: true,
			noEmit: true,
			skipLibCheck: true,
			allowImportingTsExtensions: true,
			types: ['node'],
			lib: ['es2022'],
			paths,
			...options,
		},
		files,
	};
	await writeFile(join(home, `tsconfig.${name}.json`), JSON.stringify(config, null, 2));
}

/** Declares each capability in `folder` as the function a program calls, typed from its real schemas. */
async function writeCapStubs(home: string, group: string, folder: string) {
	const stubDir = join(home, '.caps', group);
	await mkdir(stubDir, { recursive: true });
	const allFiles = await readdir(folder).catch(() => []);
	const capFiles = allFiles.filter((file) => CAP_FILE.test(file));
	for (const capFile of capFiles) {
		let importPath = relative(stubDir, join(folder, capFile));
		if (!importPath.startsWith('.')) {
			importPath = `./${importPath}`;
		}
		const stubPath = join(stubDir, capFile.replace(/\.ts$/, '.d.ts'));
		const projectionLines = (await projectionNames(join(folder, capFile))).map(
			(projectionName) => `export declare const ${projectionName}: ProjectionFn<typeof cap, ${JSON.stringify(projectionName)}>;`,
		);
		const stubSource = [
			`import type cap from ${JSON.stringify(importPath)};`,
			`import type { CapFn, ProjectionFn } from 'a-jit';`,
			`declare const fn: CapFn<typeof cap>;`,
			`export default fn;`,
			...projectionLines,
			'',
		].join('\n');
		await writeFile(stubPath, stubSource);
	}
}

/** The loader has already imported this module. One that fails to load was skipped there too. */
async function projectionNames(capPath: string): Promise<string[]> {
	try {
		const module = (await import(pathToFileURL(capPath).href)) as { default?: { projections?: Record<string, unknown> } };
		return Object.keys(module.default?.projections ?? {});
	} catch {
		return [];
	}
}
