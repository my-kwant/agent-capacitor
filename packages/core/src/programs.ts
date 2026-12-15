import { execFile } from 'node:child_process';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import * as esbuild from 'esbuild';
import { PROGRAM_NAME, importRefusal, importsRefused, outsideFiles, type ImportRule } from './imports.ts';
import { capModule, type CatalogueEntry } from './registry.ts';
import type { Gives } from './define.ts';
import { parseTarget } from './target.ts';
import { declaredSchemas, type Shape } from './sandbox/quickjs.ts';
import type { Dirs, ProgramRecord, Table } from './store.ts';

export { PROGRAM_NAME };

// Programs are .ts files in an agent's home: plain functions. They import
// "a-jit", "zod", "rxjs", and capabilities as "caps/<group>/<name>".

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNTIME = join(HERE, 'sandbox', 'runtime.ts');
const require = createRequire(import.meta.url);
const TSC = join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');
/** The node_modules that holds zod, for bundling programs. */
const MODULES = dirname(dirname(require.resolve('zod/package.json')));

/** A capability's file name; "_"-prefixed helpers and .mock.ts files don't match. */
const CAP_FILE = /^[a-z][\w-]*\.ts$/;

/** The tsconfig for one agent's home: real types for "a-jit" and only its own groups. */
async function writeTsconfig(dirs: Dirs, agent: string, groups: readonly string[], name: string, files: string[], options: object = {}) {
	const home = join(dirs.homes, agent);
	const definePath = relative(home, join(HERE, 'define.ts'));
	const paths: Record<string, string[]> = { 'a-jit': [definePath] };
	for (const group of groups) {
		await writeCapStubs(dirs, home, group);
		paths[`caps/${group}/*`] = [`./.caps/${group}/*`];
	}
	const config = {
		compilerOptions: {
			target: 'ES2022',
			module: 'preserve',
			moduleResolution: 'bundler',
			// Fully strict: without noImplicitAny, `[]` is typed never[], which models trip over more than untyped parameters.
			strict: true,
			noEmit: true,
			skipLibCheck: true,
			allowImportingTsExtensions: true,
			types: ['node'],
			lib: ['es2022'],
			paths,
			...options,
		},
		// Only these files, and whatever they import, including other programs.
		files,
	};
	await writeFile(join(home, `tsconfig.${name}.json`), JSON.stringify(config, null, 2));
}

/**
 * What `import x from "caps/<group>/<name>"` is to the typecheck: the
 * capability as a function (CapFn), typed from its real schemas. Written for
 * each granted group into `<home>/.caps/`.
 */
async function writeCapStubs(dirs: Dirs, home: string, group: string) {
	const stubDir = join(home, '.caps', group);
	await mkdir(stubDir, { recursive: true });
	const groupDir = join(dirs.caps, group);
	const allFiles = await readdir(groupDir).catch(() => []);
	const capFiles = allFiles.filter((file) => CAP_FILE.test(file));
	for (const capFile of capFiles) {
		let importPath = relative(stubDir, join(groupDir, capFile));
		if (!importPath.startsWith('.')) {
			importPath = `./${importPath}`;
		}
		const stubPath = join(stubDir, capFile.replace(/\.ts$/, '.d.ts'));
		const projectionLines = (await projectionNames(join(groupDir, capFile))).map(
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

/**
 * A capability's projection names, read from the module itself: the loader
 * has already imported it, so this is the same module. One that fails to load
 * has none here; the loader skipped it too.
 */
async function projectionNames(capPath: string): Promise<string[]> {
	try {
		const module = (await import(pathToFileURL(capPath).href)) as { default?: { projections?: Record<string, unknown> } };
		return Object.keys(module.default?.projections ?? {});
	} catch {
		return [];
	}
}

export type CheckResult = { ok: true } | { ok: false; errors: string };

/** Whose programs: the agent's name, for its home, and its groups, for what its programs may import. */
export type ProgramsOwner = { readonly name: string; readonly groups: readonly string[] };

/**
 * One agent's programs: files in its home under `dirs.homes`, typechecked
 * against the capabilities under `dirs.caps` that its groups reach. What each
 * save found (broken, or what the program gives and declares) is kept in the
 * store's table.
 */
export class Programs {
	constructor(
		private readonly dirs: Dirs,
		/** What the last save of each program found, as "<agent>/<name>". */
		private readonly records: Table<ProgramRecord>,
		/** The catalogue: what a program's capability imports are bundled from. */
		private readonly caps: ReadonlyMap<string, CatalogueEntry>,
		private readonly owner: ProgramsOwner,
	) { }

	private recordOf(name: string): ProgramRecord | undefined {
		return this.records.get(`${this.owner.name}/${name}`);
	}

	/** A program whose last save didn't typecheck. It doesn't run. */
	isBroken(name: string): boolean {
		return this.recordOf(name)?.state === 'broken';
	}

	/**
	 * What a program gives and declares, as its last save found: known before
	 * it runs, so a sink can refuse it or describe it without starting it.
	 * Undefined for one that is broken, was never saved through here, or whose
	 * kind couldn't be told.
	 */
	shapeOf(name: string): Shape | undefined {
		const record = this.recordOf(name);
		if (record?.state !== 'checked' || record.gives === undefined) {
			return undefined;
		}
		return record.schema === undefined ? { gives: record.gives } : { gives: record.gives, schema: record.schema };
	}

	/** The program names, sorted. */
	async list(): Promise<string[]> {
		const files = await readdir(join(this.dirs.homes, this.owner.name)).catch(() => []);
		return files.filter((file) => PROGRAM_FILE.test(file)).map((file) => file.replace(/\.ts$/, '')).sort();
	}

	/** A program's source, or undefined if there is none. */
	read(name: string): Promise<string | undefined> {
		return readFile(join(this.dirs.homes, this.owner.name, `${name}.ts`), 'utf8').catch(() => undefined);
	}

	/** Saves a program, typechecks it, and records what was found. */
	async save(name: string, source: string): Promise<CheckResult> {
		const { dirs, owner } = this;
		const key = `${owner.name}/${name}`;
		const result = await saveProgram(dirs, owner.name, owner.groups, name, source);
		if (!result.ok) {
			this.records.set(key, { state: 'broken' });
			return result;
		}
		// Two probes, side by side: its kind from its types, and its schemas from
		// loading it. A module that fails to load declares nothing here; running it says why.
		const [gives, schema] = await Promise.all([
			kindFromTypes(dirs, owner.name, owner.groups, name),
			this.bundle(name).then(declaredSchemas).catch(() => undefined),
		]);
		const record: ProgramRecord = { state: 'checked' };
		if (gives !== undefined) {
			record.gives = gives;
		}
		if (schema !== undefined) {
			record.schema = schema;
		}
		this.records.set(key, record);
		return result;
	}

	/** Typechecks a view's source against what `target` (a program, or "caps/…") gives. */
	checkView(target: string, source: string, modules: readonly string[] = []): Promise<CheckResult> {
		return checkView(this.dirs, this.owner.name, this.owner.groups, target, source, modules);
	}

	bundle(name: string): Promise<string> {
		return bundleProgram(this.dirs, this.owner.name, name, this.caps);
	}
}

/** A program's file: a view's working files (view.x.tsx, x.props.d.ts) and tsconfigs don't match. */
const PROGRAM_FILE = /^[a-z][a-z0-9-]*\.ts$/;

/**
 * Writes a program and typechecks it. A program that imports what it may not
 * is refused before it is written, so no tool ever reads what it names.
 */
async function saveProgram(dirs: Dirs, agent: string, groups: readonly string[], name: string, source: string): Promise<CheckResult> {
	const home = await homeOf(dirs, agent);
	const refused = importsRefused(source, home, { kind: 'program', home });
	if (refused.length > 0) {
		return { ok: false, errors: refused.join('\n') };
	}
	await writeTsconfig(dirs, agent, groups, name, [`${name}.ts`]);
	await writeFile(join(home, `${name}.ts`), source);
	return typecheck(dirs, home, groups, name);
}

/**
 * What a program gives, read from its types. The probe file assigns the
 * answer, a type, to a constant of a type nothing fits, so tsc's one error
 * names it: `Type '"many"' is not assignable to type '"?"'`. Nothing is
 * emitted: asking tsc for declarations instead writes one beside every file
 * the program imports, outside the home. A run of tsc apart from the
 * program's own typecheck, so the probe can't add errors to it. Undefined
 * when the types don't say: a return type of `any`, or one that may be
 * either kind.
 *
 * "one" may still turn out to be none: `Promise<number | undefined>` is one.
 */
async function kindFromTypes(dirs: Dirs, agent: string, groups: readonly string[], name: string): Promise<Gives | undefined> {
	const home = await homeOf(dirs, agent);
	const probe = `${name}.kind`;
	await writeFile(
		join(home, `${probe}.ts`),
		`import type { Subscribable } from 'a-jit';
import program from './${name}.ts';
type IsAny<T> = 0 extends 1 & T ? true : false;
type KindOfResult<R> = IsAny<R> extends true
	? 'unknown'
	: [R] extends [AsyncIterable<unknown> | Subscribable<any>]
	? 'many'
	: [Awaited<R>] extends [void]
	? 'none'
	: 'one';
type KindOf<P> = IsAny<P> extends true ? 'unknown' : P extends Subscribable<any> ? 'many' : P extends (...args: any[]) => infer R ? KindOfResult<R> : 'unknown';
declare const kind: KindOf<typeof program>;
export const answer: '?' = kind;
`,
	);
	await writeTsconfig(dirs, agent, groups, probe, [`${probe}.ts`]);
	const reported = await promisify(execFile)(TSC, ['-p', `tsconfig.${probe}.json`], { cwd: home, timeout: 60_000 }).then(
		() => '',
		(failure: { stdout?: string }) => failure.stdout ?? '',
	);
	const kind = /Type '"(one|many|none)"' is not assignable to type '"\?"'/.exec(reported)?.[1];
	return kind as Gives | undefined;
}

/** An agent's home, created if it isn't there, as tsc names it: with symbolic links resolved. */
async function homeOf(dirs: Dirs, agent: string): Promise<string> {
	const home = join(dirs.homes, agent);
	await mkdir(home, { recursive: true });
	return realpath(home);
}

/**
 * Typechecks a view against what its source gives: `ViewProps` is declared
 * from the program's or capability's real output type.
 */
async function checkView(dirs: Dirs, agent: string, groups: readonly string[], target: string, source: string, modules: readonly string[]): Promise<CheckResult> {
	const home = await homeOf(dirs, agent);
	const refused = importsRefused(source, home, { kind: 'view', modules });
	if (refused.length > 0) {
		return { ok: false, errors: refused.join('\n') };
	}
	const name = `view.${target.replace(/\//g, '-')}`;
	let sourceImport = `./${target}.ts`;
	if (parseTarget(target).kind === 'capability') {
		sourceImport = target;
	}
	await writeFile(
		join(home, `${name}.props.d.ts`),
		`import type { OutputOf } from 'a-jit';
import type Source from ${JSON.stringify(sourceImport)};
type Value = OutputOf<typeof Source>;
declare global {
  /**
   * What every view receives. A type argument is accepted, as React code
   * often writes one, and ignored: props are always the real output type.
   */
  type ViewProps<_Given = unknown> = {
    /** Every value so far, oldest first (the last 200). */
    values: Value[];
    /** The latest value; undefined until the first arrives. */
    latest: Value | undefined;
    status: 'loading' | 'open' | 'done' | 'error';
    error?: string;
  };
}
// Models often import it from react; that works too, as the same type. The
// build drops the import, since it is only a type.
declare module 'react' {
  export type ViewProps<_Given = unknown> = globalThis.ViewProps;
}
export {};
`,
	);
	// A source that gives nothing has nothing to show. Checked in a file of its own: errors in a .d.ts are skipped.
	await writeFile(
		join(home, `${name}.gives.ts`),
		`import type { OutputOf } from 'a-jit';
import type Source from ${JSON.stringify(sourceImport)};
type MustGiveValues<Gives extends true> = Gives;
export type Checked = MustGiveValues<[OutputOf<typeof Source>] extends [void] ? 'it gives nothing' : true>;
`,
	);
	await writeFile(join(home, `${name}.tsx`), source);
	await writeTsconfig(dirs, agent, groups, name, [`${name}.tsx`, `${name}.props.d.ts`, `${name}.gives.ts`], {
		jsx: 'react-jsx',
		// Checked as React, the types models know; built as preact/compat (agents/src/views.ts).
		jsxImportSource: 'react',
		types: [],
		lib: ['es2022', 'dom'],
	});
	return typecheck(dirs, home, groups, name);
}

/**
 * Runs tsc over one program or view. `--listFiles` says every file it read:
 * if one is outside what the agent may import, its output is withheld, since
 * its errors would describe that file.
 */
async function typecheck(dirs: Dirs, home: string, groups: readonly string[], name: string): Promise<CheckResult> {
	let output: string;
	let passed: boolean;
	try {
		// Run from the home, so errors name the program's own file.
		const result = await promisify(execFile)(TSC, ['-p', `tsconfig.${name}.json`, '--listFiles'], { cwd: home, timeout: 60_000 });
		output = `${result.stdout}${result.stderr}`;
		passed = true;
	} catch (err) {
		const { stdout = '', stderr = '', message } = err as { stdout?: string; stderr?: string; message: string };
		output = `${stdout}${stderr}` || message;
		passed = false;
	}

	const lines = output.split('\n');
	const listed = lines.filter((line) => line.startsWith('/'));
	const readable = { home, groups, caps: await realpath(dirs.caps), files: [await realpath(join(HERE, 'define.ts'))] };
	if (outsideFiles(listed, readable).length > 0) {
		return { ok: false, errors: 'It reaches a file outside your home and your capabilities, so it was not checked. Import only what your prompt lists.' };
	}

	if (passed) {
		return { ok: true };
	}
	// TypeScript prints whole zod types; the start of each line says what is wrong.
	const errors = lines
		.filter((line) => line.trim() && !line.startsWith('/'))
		.map((line) => shortenLine(line, 320))
		.slice(0, 12)
		.join('\n')
		.trim();
	return { ok: false, errors: withHints(errors) };
}

function shortenLine(line: string, maxLength: number): string {
	if (line.length <= maxLength) {
		return line;
	}
	return `${line.slice(0, maxLength)} …`;
}

/**
 * Plain-words fixes for errors models often make. `onlyInViews`: the hint
 * applies only when the errors are in a view file.
 */
const HINTS: { pattern: RegExp; onlyInViews?: boolean; hint: string }[] = [
	{
		pattern: /to parameter of type '(undefined|Record<string, never>)'|to type 'never'/,
		hint: 'That capability takes no input: call it with no argument, e.g. telemetry().',
	},
	{
		pattern: /Cannot find module 'caps\//,
		hint: "You can only import the capabilities listed in your prompt, as 'caps/<group>/<name>'.",
	},
	{
		pattern: /"a-jit"' has no exported member '(call|values|capability)'/,
		hint: "Capabilities are functions: import one and call it, e.g. const quote = await finnhubQuote({ symbol }). A program's default export is a plain function.",
	},
	{
		pattern: /does not exist on type 'Value'|possibly 'undefined'/,
		onlyInViews: true,
		hint: 'latest is undefined until the first value arrives: check it first, e.g. if (!latest) return <div>loading…</div>.',
	},
	{
		pattern: /Cannot find module '(?!caps\/)/,
		onlyInViews: true,
		hint: 'Views can import only "react".',
	},
	{
		pattern: /'"it gives nothing"' does not satisfy/,
		hint: 'That gives nothing, so a view has nothing to show. Run it with run_program instead.',
	},
	{
		pattern: /is not assignable to type 'ZodType/,
		hint: "Schemas must be zod; reuse a capability's with x.output.",
	},
];

/** Adds a plain-words fix after errors models often make. */
function withHints(errors: string): string {
	const isInView = /view\./.test(errors);
	const lines = [errors];
	for (const { pattern, onlyInViews, hint } of HINTS) {
		if (onlyInViews && !isInView) {
			continue;
		}
		if (pattern.test(errors)) {
			lines.push(`Hint: ${hint}`);
		}
	}
	return lines.join('\n');
}

/**
 * Bundles a saved program, with zod, RxJS if it uses it, and the sandbox
 * runtime, into one script for QuickJS. The sandbox gets the timers RxJS's
 * time operators need.
 */
async function bundleProgram(dirs: Dirs, agent: string, name: string, caps: ReadonlyMap<string, CatalogueEntry>): Promise<string> {
	const home = await realpath(join(dirs.homes, agent));
	const entry = join(home, `${name}.ts`);
	const rule: ImportRule = { kind: 'program', home };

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
				const cap = caps.get(capName);
				// An unknown or ungranted capability still loads; the host refuses it when the program calls it.
				const contents = capModule(capName, cap?.schemas ?? {}, cap?.gives ?? 'one', cap?.projections ?? {});
				return { contents, resolveDir: HERE, loader: 'js' };
			});

			// Anything else a program imports must be zod or a file in its own home. Without this, a
			// relative path could bundle another agent's program, a capability's code, or any file on
			// disk, and its contents would reach the agent with no policy check and no taint.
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
			// The exports are what the host gets back from evaluating the bundle.
			// The whole module, so the runtime sees `default` and an optional `input` schema.
			contents: `export { start, schemasOf } from 'a-jit'; import { installTimers } from 'a-jit'; installTimers(); import * as program from ${JSON.stringify(entry)}; export { program };`,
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
		plugins: [plugin],
		logLevel: 'silent',
	};
	try {
		// Kept in memory: the host evaluates the text.
		const result = await esbuild.build({ ...options, write: false });
		return result.outputFiles[0]!.text;
	} catch (error) {
		// esbuild's message for a refused import is the rule's own.
		const messages = (error as { errors?: { text: string }[] }).errors ?? [];
		if (messages.length > 0) {
			throw new Error(messages.map((message) => message.text).join('\n'));
		}
		throw error;
	}
}


