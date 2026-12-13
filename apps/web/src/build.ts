import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import * as esbuild from 'esbuild';

// The page, bundled when the server starts: no build step, no output on disk.
// Components are written against React's API and run on Preact through
// preact/compat, as agents' views do.

const SRC = import.meta.dirname;
const require = createRequire(import.meta.url);

/** React is this package's own preact/compat, by absolute path, so every library gets the same Preact. */
const COMPAT = join(dirname(require.resolve('preact/package.json')), 'compat');

/** A file the page loads, by the path it asks for. */
export type PageFile = { type: string; body: string | Uint8Array<ArrayBuffer> };

/** What a bundle of the page's code needs, shared with the tests. */
export const BUNDLE_OPTIONS = {
  bundle: true,
  write: false,
  jsx: 'automatic',
  jsxImportSource: 'react',
  alias: { react: COMPAT, 'react-dom': COMPAT },
  target: 'es2022',
  logLevel: 'silent',
} satisfies esbuild.BuildOptions;

/** Silero's model, the audio worklet that feeds it, and the ONNX runtime's WebAssembly with its loader, served under /vad/. */
function vadAssets(): string[] {
  const vad = dirname(require.resolve('@ricky0123/vad-web'));
  const onnx = dirname(require.resolve('onnxruntime-web/wasm'));
  return [join(vad, 'silero_vad_v5.onnx'), join(vad, 'vad.worklet.bundle.min.js'), join(onnx, 'ort-wasm-simd-threaded.wasm'), join(onnx, 'ort-wasm-simd-threaded.mjs')];
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
};

const typeOf = (path: string) => TYPES[path.slice(path.lastIndexOf('.'))] ?? 'application/octet-stream';

export async function buildPage(): Promise<ReadonlyMap<string, PageFile>> {
  const OUT = '/page';
  // Split, so the voice code (Silero and its runtime) loads only when the microphone is turned on.
  const result = await esbuild.build({
    ...BUNDLE_OPTIONS,
    entryPoints: { app: join(SRC, 'main.tsx') },
    outdir: OUT,
    splitting: true,
    chunkNames: 'chunk-[hash]',
    format: 'esm',
    minify: true,
    legalComments: 'none',
  });
  const files = new Map<string, PageFile>();
  const add = (path: string, body: string | Uint8Array<ArrayBuffer>) => files.set(path, { type: typeOf(path), body });

  files.set('/', { type: TYPES['.html']!, body: await readFile(join(SRC, 'index.html'), 'utf8') });
  add('/styles.css', await readFile(join(SRC, 'styles.css'), 'utf8'));
  for (const output of result.outputFiles) {
    add(output.path.slice(OUT.length), output.text);
  }
  for (const asset of vadAssets()) {
    add(`/vad/${basename(asset)}`, new Uint8Array(await readFile(asset)));
  }
  return files;
}
