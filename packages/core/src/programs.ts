import { execFile } from 'node:child_process';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import * as esbuild from 'esbuild';
import { capModule, type Capability } from './registry.ts';

// Programs are .ts files in an agent's home, written with the same
// request/stream/event as capabilities. They import "a-jit", "zod", and
// capabilities as "caps/<group>/<name>".

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNTIME = join(HERE, 'sandbox', 'runtime.ts');
const require = createRequire(import.meta.url);
const TSC = join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');
/** The node_modules that holds zod, for bundling programs. */
const MODULES = dirname(dirname(require.resolve('zod/package.json')));

export const PROGRAM_NAME = /^[a-z][a-z0-9-]{0,40}$/;

/** Where capabilities are loaded from and where agent homes are written. The app sets both before anything runs. */
export type Dirs = { caps: string; homes: string };
let current: Dirs | undefined;

export function configure(next: Dirs) {
  current = next;
}

export function dirs(): Dirs {
  if (!current) throw new Error('@ajit/core: call configure({ caps, homes }) first.');
  return current;
}

export const programPath = (agent: string, name: string) => join(dirs().homes, agent, `${name}.ts`);

/** The tsconfig for one agent's home: real types for "a-jit" and only its own groups. */
async function writeTsconfig(agent: string, groups: readonly string[], name: string, files: string[], options: object = {}) {
  const home = join(dirs().homes, agent);
  const rel = (path: string) => relative(home, path);
  const paths: Record<string, string[]> = { 'a-jit': [rel(join(HERE, 'define.ts'))] };
  for (const group of groups) {
    await writeCapStubs(home, group);
    paths[`caps/${group}/*`] = [`./.caps/${group}/*`];
  }
  const config = {
    compilerOptions: {
      target: 'ES2022',
      module: 'preserve',
      moduleResolution: 'bundler',
      // The standard strict setting. Turning noImplicitAny off made `[]` a never[], which cost more turns than untyped parameters did.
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
async function writeCapStubs(home: string, group: string) {
  const dir = join(home, '.caps', group);
  await mkdir(dir, { recursive: true });
  const files = (await readdir(join(dirs().caps, group)).catch(() => [])).filter((f) => /^[a-z][\w-]*\.ts$/.test(f));
  for (const file of files) {
    const real = relative(dir, join(dirs().caps, group, file));
    await writeFile(
      join(dir, file.replace(/\.ts$/, '.d.ts')),
      `import type cap from ${JSON.stringify(real.startsWith('.') ? real : `./${real}`)};
import type { CapFn } from 'a-jit';
declare const fn: CapFn<typeof cap>;
export default fn;
`,
    );
  }
}

export type CheckResult = { ok: true } | { ok: false; errors: string };

/** Programs whose last save didn't typecheck, as "<agent>/<name>". They don't run. */
const broken = new Set<string>();
export const isBroken = (agent: string, name: string) => broken.has(`${agent}/${name}`);

/** Saves a program and typechecks the agent's home. */
export async function saveProgram(agent: string, groups: readonly string[], name: string, source: string): Promise<CheckResult> {
  const home = join(dirs().homes, agent);
  await mkdir(home, { recursive: true });
  await writeTsconfig(agent, groups, name, [`${name}.ts`]);
  await writeFile(programPath(agent, name), source);
  const result = await typecheck(home, name);
  if (result.ok) broken.delete(`${agent}/${name}`);
  else broken.add(`${agent}/${name}`);
  return result;
}

/**
 * Typechecks a view against what its source gives: `ViewProps` is declared
 * from the program's or capability's real output type.
 */
export async function checkView(agent: string, groups: readonly string[], target: string, source: string): Promise<CheckResult> {
  const home = join(dirs().homes, agent);
  await mkdir(home, { recursive: true });
  const name = `view.${target.replace(/\//g, '-')}`;
  const from = target.startsWith('caps/') ? target : `./${target}.ts`;
  await writeFile(
    join(home, `${name}.props.d.ts`),
    `import type { OutputOf } from 'a-jit';
import type Source from ${JSON.stringify(from)};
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
  await writeFile(join(home, `${name}.tsx`), source);
  await writeTsconfig(agent, groups, name, [`${name}.tsx`, `${name}.props.d.ts`], {
    jsx: 'react-jsx',
    // Checked as React, the types models know; built as preact/compat (agents/src/views.ts).
    jsxImportSource: 'react',
    types: [],
    lib: ['es2022', 'dom'],
  });
  return typecheck(home, name);
}

async function typecheck(home: string, name: string): Promise<CheckResult> {
  try {
    // Run from the home, so errors name the program's own file.
    await promisify(execFile)(TSC, ['-p', `tsconfig.${name}.json`], { cwd: home, timeout: 60_000 });
    return { ok: true };
  } catch (err) {
    const { stdout = '', stderr = '' } = err as { stdout?: string; stderr?: string };
    const errors = `${stdout}${stderr}`
      .split('\n')
      // TypeScript prints whole zod types; the start of the line says what is wrong.
      .map((line) => (line.length > 320 ? `${line.slice(0, 320)} …` : line))
      .slice(0, 12)
      .join('\n')
      .trim();
    return { ok: false, errors: hint(errors || `${stdout}${stderr}`.trim()) };
  }
}

/** Adds a plain-words fix after errors models often make. */
function hint(errors: string): string {
  const hints = new Set<string>();
  if (/to parameter of type '(undefined|Record<string, never>)'|to type 'never'/.test(errors)) hints.add('That capability takes no input: call it with no argument, e.g. telemetry().');
  if (/Cannot find module 'caps\//.test(errors)) hints.add("You can only import the capabilities listed in your prompt, as 'caps/<group>/<name>'.");
  if (/does not exist on type 'Value'|possibly 'undefined'/.test(errors) && /view\./.test(errors)) hints.add('latest is undefined until the first value arrives: check it first, e.g. if (!latest) return <div>loading…</div>.');
  if (/Cannot find module '(?!caps\/)/.test(errors) && /view\./.test(errors)) hints.add('Views can import only "react".');
  if (/is not assignable to type 'ZodType/.test(errors)) hints.add('Schemas must be zod; reuse a capability\'s with x.output.');
  return [errors, ...[...hints].map((h) => `Hint: ${h}`)].join('\n');
}

/** Bundles a saved program, with zod and the sandbox runtime, into one script for QuickJS. */
export async function bundleProgram(agent: string, name: string, caps: ReadonlyMap<string, Capability>): Promise<string> {
  const entry = programPath(agent, name);
  const plugin: esbuild.Plugin = {
    name: 'a-jit',
    setup(build) {
      build.onResolve({ filter: /^a-jit$/ }, () => ({ path: RUNTIME }));
      build.onResolve({ filter: /^caps\// }, (args) => ({ path: args.path.replace(/^caps\//, '').replace(/\.(ts|js)$/, ''), namespace: 'cap' }));
      build.onLoad({ filter: /.*/, namespace: 'cap' }, (args) => {
        const cap = caps.get(args.path);
        // An unknown or ungranted capability still loads; the host refuses it when the program calls it.
        return { contents: capModule(args.path, cap?.schemas ?? { declarations: [] }, cap?.invokable.type ?? 'request'), resolveDir: HERE, loader: 'js' };
      });
      // Anything else a program imports must be zod or a file in its own home. Without this, a
      // relative path could bundle another agent's program, a capability's code, or any file on
      // disk, and its contents would reach the agent with no policy check and no taint.
      const home = join(dirs().homes, agent) + sep;
      build.onResolve({ filter: /.*/ }, (args) => {
        if (!args.importer.startsWith(home)) return undefined; // zod's and the runtime's own imports
        if (/^zod(\/|$)/.test(args.path)) return undefined;
        if (args.path.startsWith('.') && resolve(dirname(args.importer), args.path).startsWith(home)) return undefined;
        return { errors: [{ text: `A program can import only "a-jit", "zod", "caps/<group>/<name>" and files in its own home, not "${args.path}".` }] };
      });
    },
  };
  const result = await esbuild.build({
    stdin: {
      // The exports are what the host gets back from evaluating the bundle.
      // The whole module, so the runtime sees `default` and an optional `input` schema.
      contents: `export { start } from 'a-jit'; import * as program from ${JSON.stringify(entry)}; export { program };`,
      resolveDir: HERE,
      loader: 'ts',
    },
    bundle: true,
    write: false,
    // CommonJS, so the host can wrap the bundle in a function that returns its exports.
    format: 'cjs',
    platform: 'neutral',
    mainFields: ['module', 'main'],
    target: 'es2020',
    nodePaths: [MODULES],
    plugins: [plugin],
    logLevel: 'silent',
  });
  return result.outputFiles[0]!.text;
}
