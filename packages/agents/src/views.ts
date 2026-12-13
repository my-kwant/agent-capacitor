import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { compile as compileTailwind } from 'tailwindcss';

// A view is a React component the agent writes. It gets the values of one
// program as props and renders inside a sandboxed iframe with no network.
// Nothing in it reaches the agent. By default React is preact/compat: models
// write the React they know, and the page stays small.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

/**
 * Libraries a view may use besides React.
 * - `recharts`: charts, as SVG. Needs the `react` runtime: under preact/compat
 *   its `<Cell>` (a colour per bar or slice) fails to render.
 * - `tailwind`: utility classes; the CSS for the classes the view names is
 *   generated when it compiles, since the frame loads nothing.
 * - `lucide`: icons, as SVG.
 */
export type ViewLibrary = 'recharts' | 'tailwind' | 'lucide';

/**
 * What views are built with: the React they run on, and the libraries they
 * may use. The default is Preact and none; the authoring eval compares others.
 */
export type ViewSetup = { runtime: 'preact' | 'react'; libraries: readonly ViewLibrary[] };

export const DEFAULT_VIEWS: ViewSetup = { runtime: 'preact', libraries: [] };

/** The module each library adds to what a view may import. Tailwind adds none: it is classes. */
const MODULES: Record<ViewLibrary, string | undefined> = {
  recharts: 'recharts',
  tailwind: undefined,
  lucide: 'lucide-react',
};

/** What a view may import besides React, for the prompt and for the build. */
export const viewModules = (setup: ViewSetup) => setup.libraries.map((library) => MODULES[library]).filter((module) => module !== undefined);

export type ViewProps = {
  /** Every value the program has given, oldest first (the last 200). */
  values: unknown[];
  /** The latest value, or undefined before the first. */
  latest: unknown;
  status: 'loading' | 'open' | 'done' | 'error';
  error?: string;
};

/** Draws the view; how depends on the runtime. `showError` puts a failure on screen. */
const DRAW: Record<ViewSetup['runtime'], string> = {
  preact: `
import { createElement as h, render } from 'preact/compat';
const draw = () => {
  try {
    render(h(View, { ...state }), root);
  } catch (err) {
    showError(err);
  }
};`,
  react: `
import { createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
// React reports a render error here, after unmounting the view.
const reactRoot = createRoot(root, { onUncaughtError: (err) => showError(err) });
const draw = () => reactRoot.render(h(View, { ...state }));`,
};

const mount = (runtime: ViewSetup['runtime']) => `
import View from 'view';
const state = { values: [], latest: undefined, status: 'loading' };
const root = document.getElementById('root');
const showError = (err) => { root.textContent = 'View error: ' + (err && err.message); };
${DRAW[runtime]}
const resize = () => parent.postMessage({ type: 'height', height: root.offsetHeight + 20 }, '*');
new ResizeObserver(resize).observe(document.body);
addEventListener('message', (event) => {
  const message = event.data;
  // Only values and status redraw. (Outside a frame, parent is this window, and
  // its own height reports would otherwise redraw it forever.)
  if (message?.type !== 'value' && message?.type !== 'status') return;
  if (message.type === 'value') {
    state.values = [...state.values, message.value].slice(-200);
    state.latest = message.value;
    state.status = 'open';
  }
  if (message.type === 'status') {
    state.status = message.status;
    state.error = message.error;
  }
  draw();
  resize();
});
draw();
resize();
`;

const STYLE = `
:root { color-scheme: dark; }
body { margin: 0; padding: 10px 12px; background: #0f1214; color: #d7dde1;
  font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
table { border-collapse: collapse; } td, th { padding: 2px 10px 2px 0; text-align: left; }
th { color: #7d8a93; font-weight: normal; }
a { color: #6cb6ff; }
`;

/** React by any of its names, and Preact itself for views written before React. */
const REACT = /^(react(\/jsx-runtime)?|react-dom(\/client)?|preact(\/hooks|\/jsx-runtime|\/compat(\/jsx-runtime|\/client)?)?)$/;

/** Whether the view's own source may import `path`. */
function mayImport(path: string, setup: ViewSetup): boolean {
  return REACT.test(path) || viewModules(setup).includes(path);
}

function allowedImports(setup: ViewSetup): string {
  return ['react', ...viewModules(setup)].map((module) => `"${module}"`).join(', ');
}

/**
 * One React for the whole view, resolved from this package and always as an
 * ES module. A library would otherwise get the copy installed nearest to it,
 * or, through a CommonJS require (as use-sync-external-store does), another
 * build of it: two copies of React's hooks state on one page, and hooks fail.
 * Under Preact, `react/x` becomes `preact/compat/x`.
 */
function oneReact(runtime: ViewSetup['runtime']): esbuild.Plugin {
  return {
    name: 'one-react',
    setup(build) {
      build.onResolve({ filter: /^react(-dom)?(\/.*)?$/ }, (args) => {
        if (args.pluginData === 'one-react') {
          return undefined;
        }
        const target = runtime === 'preact' ? `preact/compat${args.path.replace(/^react(-dom)?/, '')}` : args.path;
        return build.resolve(target, { kind: 'import-statement', resolveDir: ROOT, pluginData: 'one-react' });
      });
    },
  };
}

export type CompileResult = { ok: true; html: string } | { ok: false; errors: string };

export async function compileView(source: string, setup: ViewSetup = DEFAULT_VIEWS): Promise<CompileResult> {
  try {
    const result = await esbuild.build({
      stdin: { contents: mount(setup.runtime), resolveDir: ROOT, loader: 'js' },
      bundle: true,
      write: false,
      format: 'iife',
      target: 'es2020',
      jsx: 'automatic',
      jsxImportSource: 'react',
      define: { 'process.env.NODE_ENV': '"production"' },
      logLevel: 'silent',
      plugins: [
        oneReact(setup.runtime),
        {
          name: 'view',
          setup(build) {
            build.onResolve({ filter: /^view$/ }, () => ({ path: 'view', namespace: 'view' }));
            build.onLoad({ filter: /.*/, namespace: 'view' }, () => ({ contents: source, loader: 'tsx', resolveDir: ROOT }));
            // The view's own imports are limited to React and the setup's
            // libraries. What those libraries import themselves is theirs.
            build.onResolve({ filter: /^[^./]/ }, (args) => {
              if (args.namespace !== 'view' || mayImport(args.path, setup)) {
                return undefined;
              }
              return { errors: [{ text: `Views may only import ${allowedImports(setup)}, not "${args.path}".` }] };
            });
          },
        },
      ],
    });
    const script = result.outputFiles[0]!.text.replace(/<\/script/gi, '<\\/script');
    const classes = setup.libraries.includes('tailwind') ? `<style>${await tailwindFor(source)}</style>` : '';
    const html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:">
<style>${STYLE}</style>${classes}</head><body><div id="root"></div><script>${script}</script></body></html>`;
    return { ok: true, html };
  } catch (err) {
    const buildErrors = (err as esbuild.BuildFailure).errors ?? [];
    const lines = buildErrors.map((buildError) => {
      const location = buildError.location;
      if (location) {
        return `${location.line}:${location.column} ${buildError.text}`;
      }
      return buildError.text;
    });
    const errors = lines.join('\n');
    return { ok: false, errors: errors || String(err) };
  }
}

let tailwind: ReturnType<typeof compileTailwind> | undefined;

/**
 * The Tailwind CSS for the classes a view names. Every word of the source is
 * a candidate; Tailwind keeps those that are classes. Its reset (preflight) is
 * left out, so the frame keeps the page's dark, monospace look.
 */
async function tailwindFor(source: string): Promise<string> {
  tailwind ??= compileTailwind('@import "tailwindcss/theme.css" layer(theme);\n@import "tailwindcss/utilities.css" layer(utilities);', {
    base: ROOT,
    loadStylesheet: async (id: string, base: string) => {
      const path = require.resolve(id, { paths: [base] });
      return { path, base: dirname(path), content: await readFile(path, 'utf8') };
    },
  });
  const candidates = source.split(/[\s"'`{}(),;<>=]+/).filter(Boolean);
  return (await tailwind).build(candidates).replace(/<\/style/gi, '<\\/style');
}
