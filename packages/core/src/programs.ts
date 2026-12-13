import { execFile } from 'node:child_process';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import * as esbuild from 'esbuild';
import { capModule, type Capability } from './registry.ts';

// Programs are .ts files in an agent's home, written with the same
// capability() as capabilities, or as plain functions. They import "a-jit", "zod", and
// capabilities as "caps/<group>/<name>".

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNTIME = join(HERE, 'sandbox', 'runtime.ts');
const require = createRequire(import.meta.url);
const TSC = join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');
/** The node_modules that holds zod, for bundling programs. */
const MODULES = dirname(dirname(require.resolve('zod/package.json')));

export const PROGRAM_NAME = /^[a-z][a-z0-9-]{0,40}$/;

/** A capability's file name; "_"-prefixed helpers and .mock.ts files don't match. */
const CAP_FILE = /^[a-z][\w-]*\.ts$/;

/** Where capabilities are loaded from and where agent homes are written. The app sets both before anything runs. */
export type Dirs = { caps: string; homes: string };
let current: Dirs | undefined;

export function configure(next: Dirs) {
  current = next;
}

export function dirs(): Dirs {
  if (!current) {
    throw new Error('@ajit/core: call configure({ caps, homes }) first.');
  }
  return current;
}

export function programPath(agent: string, name: string): string {
  return join(dirs().homes, agent, `${name}.ts`);
}

/** The tsconfig for one agent's home: real types for "a-jit" and only its own groups. */
async function writeTsconfig(agent: string, groups: readonly string[], name: string, files: string[], options: object = {}) {
  const home = join(dirs().homes, agent);
  const definePath = relative(home, join(HERE, 'define.ts'));
  const paths: Record<string, string[]> = { 'a-jit': [definePath] };
  for (const group of groups) {
    await writeCapStubs(home, group);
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
async function writeCapStubs(home: string, group: string) {
  const stubDir = join(home, '.caps', group);
  await mkdir(stubDir, { recursive: true });
  const groupDir = join(dirs().caps, group);
  const allFiles = await readdir(groupDir).catch(() => []);
  const capFiles = allFiles.filter((file) => CAP_FILE.test(file));
  for (const capFile of capFiles) {
    let importPath = relative(stubDir, join(groupDir, capFile));
    if (!importPath.startsWith('.')) {
      importPath = `./${importPath}`;
    }
    const stubPath = join(stubDir, capFile.replace(/\.ts$/, '.d.ts'));
    const stubSource = `import type cap from ${JSON.stringify(importPath)};
import type { CapFn } from 'a-jit';
declare const fn: CapFn<typeof cap>;
export default fn;
`;
    await writeFile(stubPath, stubSource);
  }
}

export type CheckResult = { ok: true } | { ok: false; errors: string };

/** Programs whose last save didn't typecheck, as "<agent>/<name>". They don't run. */
const broken = new Set<string>();

export function isBroken(agent: string, name: string): boolean {
  return broken.has(`${agent}/${name}`);
}

/** Saves a program and typechecks the agent's home. */
export async function saveProgram(agent: string, groups: readonly string[], name: string, source: string): Promise<CheckResult> {
  const home = join(dirs().homes, agent);
  await mkdir(home, { recursive: true });
  await writeTsconfig(agent, groups, name, [`${name}.ts`]);
  await writeFile(programPath(agent, name), source);
  const result = await typecheck(home, name);
  const key = `${agent}/${name}`;
  if (result.ok) {
    broken.delete(key);
  } else {
    broken.add(key);
  }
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
  let sourceImport = `./${target}.ts`;
  if (target.startsWith('caps/')) {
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
    const output = `${stdout}${stderr}`;
    // TypeScript prints whole zod types; the start of each line says what is wrong.
    const shortened = output
      .split('\n')
      .map((line) => shortenLine(line, 320))
      .slice(0, 12)
      .join('\n')
      .trim();
    const errors = shortened || output.trim();
    return { ok: false, errors: withHints(errors) };
  }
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

/** Bundles a saved program, with zod and the sandbox runtime, into one script for QuickJS. */
/**
 * How agents write programs that give values over time: RxJS Observables (the
 * default), or async generators. With "rxjs", programs may import "rxjs" and
 * the sandbox gets the timers its time operators need; generator programs
 * still run in it.
 */
export type ProgramStyle = 'rxjs' | 'generators';

export async function bundleProgram(
  agent: string,
  name: string,
  caps: ReadonlyMap<string, Capability>,
  style: ProgramStyle = 'rxjs',
): Promise<string> {
  const entry = programPath(agent, name);
  const home = join(dirs().homes, agent) + sep;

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
        const schemas = cap?.schemas ?? {};
        return { contents: capModule(capName, schemas, cap?.many ?? false), resolveDir: HERE, loader: 'js' };
      });

      // Anything else a program imports must be zod or a file in its own home. Without this, a
      // relative path could bundle another agent's program, a capability's code, or any file on
      // disk, and its contents would reach the agent with no policy check and no taint.
      build.onResolve({ filter: /.*/ }, (args) => {
        const importedByProgram = args.importer.startsWith(home);
        if (!importedByProgram) {
          // zod's and the runtime's own imports.
          return undefined;
        }
        const isZod = /^zod(\/|$)/.test(args.path);
        const isRxjs = style === 'rxjs' && /^rxjs(\/|$)/.test(args.path);
        if (isZod || isRxjs) {
          return undefined;
        }
        const isRelative = args.path.startsWith('.');
        if (isRelative) {
          const resolvedPath = resolve(dirname(args.importer), args.path);
          if (resolvedPath.startsWith(home)) {
            return undefined;
          }
        }
        const allowed = style === 'rxjs' ? '"a-jit", "zod", "rxjs"' : '"a-jit", "zod"';
        const message = `A program can import only ${allowed}, "caps/<group>/<name>" and files in its own home, not "${args.path}".`;
        return { errors: [{ text: message }] };
      });
    },
  };
  const result = await esbuild.build({
    stdin: {
      // The exports are what the host gets back from evaluating the bundle.
      // The whole module, so the runtime sees `default` and an optional `input` schema.
      contents: `export { start } from 'a-jit';${style === 'rxjs' ? ` import { installTimers } from 'a-jit'; installTimers();` : ''} import * as program from ${JSON.stringify(entry)}; export { program };`,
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
