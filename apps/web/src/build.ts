import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as esbuild from 'esbuild';

// The page, bundled when the server starts: no build step, no output on disk.
// Components are written against React's API and run on Preact through
// preact/compat, as agents' views do.

const SRC = import.meta.dirname;

export type PageBundle = { html: string; script: string; styles: string };

/** What a bundle of the page's code needs, shared with the tests. */
export const BUNDLE_OPTIONS = {
  bundle: true,
  write: false,
  jsx: 'automatic',
  jsxImportSource: 'react',
  alias: { react: 'preact/compat', 'react-dom': 'preact/compat' },
  target: 'es2022',
  logLevel: 'silent',
} satisfies esbuild.BuildOptions;

export async function buildPage(): Promise<PageBundle> {
  const result = await esbuild.build({
    ...BUNDLE_OPTIONS,
    entryPoints: [join(SRC, 'main.tsx')],
    format: 'esm',
    minify: true,
    legalComments: 'none',
  });
  const [html, styles] = await Promise.all([readFile(join(SRC, 'index.html'), 'utf8'), readFile(join(SRC, 'styles.css'), 'utf8')]);
  return { html, script: result.outputFiles[0]!.text, styles };
}
