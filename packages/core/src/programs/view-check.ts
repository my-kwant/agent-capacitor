import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseTarget } from '../capability/target.ts';
import { importsRefused } from './imports.ts';
import { typecheck, type Checked } from './typecheck.ts';
import { writeTsconfig, type Workspace } from './workspace.ts';

/** What a view may import besides React. `declarations`: types for `modules` that have none of their own. */
export type ViewImports = { modules: readonly string[]; calls: 'none' | 'capabilities'; declarations?: string };

/** Typechecks a view against the real output type of `target`, a program or "caps/…". */
export async function checkView(workspace: Workspace, target: string, source: string, imports: ViewImports): Promise<Checked> {
	const { home } = workspace;
	const refused = importsRefused(source, home, { kind: 'view', modules: imports.modules, calls: imports.calls });
	if (refused.length > 0) {
		return { result: { ok: false, errors: refused.join('\n') }, programs: [] };
	}

	const name = `view.${target.replace(/\//g, '-')}`;
	const sourceImport = parseTarget(target).kind === 'capability' ? target : `./${target}.ts`;
	await writeFile(join(home, `${name}.props.d.ts`), propsSource(sourceImport, imports.declarations ?? ''));
	await writeFile(join(home, `${name}.gives.ts`), givesSource(sourceImport));
	await writeFile(join(home, `${name}.tsx`), source);
	await writeTsconfig(workspace, name, [`${name}.tsx`, `${name}.props.d.ts`, `${name}.gives.ts`], {
		jsx: 'react-jsx',
		// Checked as React, the types models know; built as preact/compat (runtime/src/view-compile.ts).
		jsxImportSource: 'react',
		types: [],
		lib: ['es2022', 'dom'],
	});
	return typecheck(workspace, name);
}

/** Declares the global `ViewProps`. */
const propsSource = (sourceImport: string, declarations: string) => `import type { OutputOf } from 'a-jit';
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
${declarations}
export {};
`;

/** Fails the check for a source that gives nothing. Its own file, since tsc skips errors in a .d.ts. */
const givesSource = (sourceImport: string) => `import type { OutputOf } from 'a-jit';
import type Source from ${JSON.stringify(sourceImport)};
type MustGiveValues<Gives extends true> = Gives;
export type Checked = MustGiveValues<[OutputOf<typeof Source>] extends [void] ? 'it gives nothing' : true>;
`;
