import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

// A view is a React component the agent writes. It gets the values of one
// program as props and renders inside a sandboxed iframe with no network.
// Nothing in it reaches the agent. React is preact/compat: models write the
// React they know, and the page stays small.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export type ViewProps = {
  /** Every value the program has given, oldest first (the last 200). */
  values: unknown[];
  /** The latest value, or undefined before the first. */
  latest: unknown;
  status: 'loading' | 'open' | 'done' | 'error';
  error?: string;
};

const MOUNT = `
import { createElement as h, render } from 'preact/compat';
import View from 'view';
const state = { values: [], latest: undefined, status: 'loading' };
const draw = () => render(h(View, { ...state }), document.getElementById('root'));
const resize = () => parent.postMessage({ type: 'height', height: document.getElementById('root').offsetHeight + 20 }, '*');
new ResizeObserver(resize).observe(document.body);
addEventListener('message', (e) => {
  const m = e.data;
  if (m.type === 'value') { state.values = [...state.values, m.value].slice(-200); state.latest = m.value; state.status = 'open'; }
  if (m.type === 'status') { state.status = m.status; state.error = m.error; }
  try { draw(); } catch (err) { document.getElementById('root').textContent = 'View error: ' + err.message; }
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

/** Before and after the alias, and Preact itself for views written before React. */
const ALLOWED = /^(react(\/jsx-runtime)?|react-dom(\/client)?|preact(\/hooks|\/jsx-runtime|\/compat(\/jsx-runtime|\/client)?)?)$/;

export type CompileResult = { ok: true; html: string } | { ok: false; errors: string };

export async function compileView(source: string): Promise<CompileResult> {
  try {
    const result = await esbuild.build({
      stdin: { contents: MOUNT, resolveDir: ROOT, loader: 'js' },
      bundle: true,
      write: false,
      format: 'iife',
      target: 'es2020',
      jsx: 'automatic',
      jsxImportSource: 'react',
      alias: { react: 'preact/compat', 'react-dom': 'preact/compat' },
      logLevel: 'silent',
      plugins: [
        {
          name: 'view',
          setup(build) {
            build.onResolve({ filter: /^view$/ }, () => ({ path: 'view', namespace: 'view' }));
            build.onLoad({ filter: /.*/, namespace: 'view' }, () => ({ contents: source, loader: 'tsx', resolveDir: ROOT }));
            // React (as preact/compat) is the only library a view may import.
            build.onResolve({ filter: /^[^./]/ }, (args) =>
              ALLOWED.test(args.path) ? undefined : { errors: [{ text: `Views may only import "react", not "${args.path}".` }] },
            );
          },
        },
      ],
    });
    const script = result.outputFiles[0]!.text.replace(/<\/script/gi, '<\\/script');
    const html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:">
<style>${STYLE}</style></head><body><div id="root"></div><script>${script}</script></body></html>`;
    return { ok: true, html };
  } catch (err) {
    const errors = (err as esbuild.BuildFailure).errors?.map((e) => `${e.location ? `${e.location.line}:${e.location.column} ` : ''}${e.text}`).join('\n');
    return { ok: false, errors: errors || String(err) };
  }
}
