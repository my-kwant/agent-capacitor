import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { compile as compileTailwind } from 'tailwindcss';
import { CAPS_PREFIX, importRefusal, type ViewImports } from '@ajit/core';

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
export type ViewSetup = { runtime: 'preact' | 'react'; libraries: readonly ViewLibrary[]; calls: ViewCalls };

/**
 * Whether a view may call capabilities (design.md, "Interactive views").
 * - `none`: a view has its one feed and calls nothing.
 * - `capabilities`: a view imports capabilities and calls them as a program
 *   does, and `useValue` from "a-jit" binds a stream's value to a setter.
 *   The app's default.
 */
export type ViewCalls = 'none' | 'capabilities';

export const DEFAULT_VIEWS: ViewSetup = { runtime: 'preact', libraries: [], calls: 'capabilities' };

/** The module a view imports its hook from. */
const HOOK_MODULE = 'a-jit';

/** The module each library adds to what a view may import. Tailwind adds none: it is classes. */
const MODULES: Record<ViewLibrary, string | undefined> = {
  recharts: 'recharts',
  tailwind: undefined,
  lucide: 'lucide-react',
};

/** What a view may import besides React, for the prompt and for the build. */
export const viewModules = (setup: ViewSetup) => setup.libraries.map((library) => MODULES[library]).filter((module) => module !== undefined);

/** What `useValue` is to the typecheck. */
const HOOK_TYPES = `
declare module '${HOOK_MODULE}' {
  /**
   * The latest value of a stream capability, and a setter. The setter shows
   * the new value at once and calls \`write\` with it; if that fails, the
   * stream's value comes back. Without \`write\` the setter only changes
   * what is shown until the stream's next value.
   */
  export function useValue<Value>(
    stream: () => AsyncIterable<Value>,
    write?: (next: Value) => Promise<unknown>,
  ): [value: Value | undefined, setValue: (next: Value) => void, status: 'idle' | 'pending' | 'error'];
}`;

/** For a view that keeps a capability's value in state: \`useState<ValueOf<typeof x>>()\`. */
const VALUE_OF = `
declare global {
  /** What a capability gives: one value of a stream, or what a request resolves with. */
  type ValueOf<Cap> = Cap extends (...input: any[]) => AsyncIterable<infer Value> ? Value : Cap extends (...input: any[]) => Promise<infer Value> ? Value : never;
}`;

/** What a view may import besides React, for its typecheck. */
export function viewImports(setup: ViewSetup): ViewImports {
  if (setup.calls === 'none') {
    return { modules: viewModules(setup), calls: 'none' };
  }
  return { modules: [...viewModules(setup), HOOK_MODULE], calls: 'capabilities', declarations: `${VALUE_OF}${HOOK_TYPES}` };
}

/**
 * The messages a view posts to call a capability, and the functions its
 * imports become. A view posts \`call-open\` and \`call-close\`; the host
 * answers with \`call-value\`, \`call-end\` and \`call-error\`, by id.
 */
const CHANNEL = `
const handlers = new Map();
let nextId = 1;
addEventListener('message', (event) => {
  const message = event.data;
  if (!message || (message.type !== 'call-value' && message.type !== 'call-end' && message.type !== 'call-error')) return;
  const handler = handlers.get(message.id);
  if (handler) handler(message);
});
const open = (name, input, handler) => {
  const id = nextId++;
  handlers.set(id, handler);
  parent.postMessage({ type: 'call-open', id, name, input }, '*');
  return id;
};
const close = (id) => {
  if (handlers.delete(id)) parent.postMessage({ type: 'call-close', id }, '*');
};

/** One value, or none: a promise. */
export const one = (name, input) =>
  new Promise((resolve, reject) => {
    const id = open(name, input, (message) => {
      if (message.type === 'call-error') {
        handlers.delete(id);
        reject(new Error(message.error));
        return;
      }
      if (message.type === 'call-value') close(id);
      else handlers.delete(id);
      resolve(message.value);
    });
  });

/** Many values: an async iterable, opened when first read and closed when left. */
export const many = (name, input) => {
  const queue = [];
  let id;
  let state = 'new';
  let error;
  let wake = () => {};
  const iterator = {
    [Symbol.asyncIterator]: () => iterator,
    async next() {
      if (state === 'new') {
        state = 'open';
        id = open(name, input, (message) => {
          if (message.type === 'call-value') queue.push(message.value);
          else {
            handlers.delete(id);
            state = 'ended';
            if (message.type === 'call-error') error = new Error(message.error);
          }
          wake();
        });
      }
      while (queue.length === 0 && state === 'open') await new Promise((resolve) => (wake = resolve));
      if (queue.length > 0) return { value: queue.shift(), done: false };
      if (error) throw error;
      return { value: undefined, done: true };
    },
    async return() {
      if (state === 'open') close(id);
      state = 'ended';
      wake();
      return { value: undefined, done: true };
    },
  };
  return iterator;
};
`;

/**
 * `useValue`: a stream's latest value in state for as long as the component
 * is mounted, and a setter that writes through.
 */
const HOOK = `
import { useEffect, useRef, useState } from 'react';

export function useValue(stream, write) {
  const [live, setLive] = useState(undefined);
  // What the setter last showed, until the stream says otherwise.
  const [shown, setShown] = useState(undefined);
  const [status, setStatus] = useState('idle');
  const writes = useRef(0);
  useEffect(() => {
    const reading = stream()[Symbol.asyncIterator]();
    let stopped = false;
    (async () => {
      try {
        while (!stopped) {
          const result = await reading.next();
          if (result.done || stopped) return;
          setLive(result.value);
          // A value that arrives while a write is going is from before it.
          if (writes.current === 0) setShown(undefined);
        }
      } catch { /* a stream that fails keeps its last value */ }
    })();
    return () => {
      stopped = true;
      if (reading.return) reading.return();
    };
  }, [stream]);
  const setValue = (next) => {
    setShown({ value: next });
    if (!write) return;
    writes.current++;
    setStatus('pending');
    Promise.resolve()
      .then(() => write(next))
      .then(
        () => {
          writes.current--;
          if (writes.current === 0) setStatus('idle');
        },
        () => {
          writes.current--;
          setShown(undefined);
          setStatus('error');
        },
      );
  };
  return [shown ? shown.value : live, setValue, status];
}`;

/** How many values a capability gives, by its name without "caps/", or undefined if there is none. */
export type GivesOf = (capName: string) => 'one' | 'many' | 'none' | undefined;

/** A view's capability imports and its hook, built into the frame. */
function viewCalls(setup: ViewSetup, givesOf: GivesOf): esbuild.Plugin {
  return {
    name: 'view-calls',
    setup(build) {
      build.onResolve({ filter: /^ajit-channel$/ }, () => ({ path: 'channel', namespace: 'view-calls' }));
      build.onResolve({ filter: /.*/ }, (args) => {
        if (args.namespace !== 'view' || setup.calls === 'none') {
          return undefined;
        }
        if (args.path === HOOK_MODULE) {
          return { path: 'hook', namespace: 'view-calls' };
        }
        if (args.path.startsWith(CAPS_PREFIX)) {
          const capName = args.path.slice(CAPS_PREFIX.length).replace(/\.(ts|js)$/, '');
          const gives = givesOf(capName);
          if (gives === undefined) {
            return { errors: [{ text: `There is no capability ${args.path}.` }] };
          }
          return { path: `${gives}:${capName}`, namespace: 'view-cap' };
        }
        return undefined;
      });
      build.onLoad({ filter: /.*/, namespace: 'view-calls' }, (args) => ({
        contents: args.path === 'channel' ? CHANNEL : HOOK,
        loader: 'js',
        resolveDir: ROOT,
      }));
      build.onLoad({ filter: /.*/, namespace: 'view-cap' }, (args) => {
        const [gives, capName] = args.path.split(':') as [string, string];
        const call = gives === 'many' ? 'many' : 'one';
        const name = JSON.stringify(`${CAPS_PREFIX}${capName}`);
        return {
          contents: `import { ${call} } from 'ajit-channel';\nexport default (input) => ${call}(${name}, input);`,
          loader: 'js',
          resolveDir: ROOT,
        };
      });
    },
  };
}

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

export async function compileView(source: string, setup: ViewSetup = DEFAULT_VIEWS, givesOf: GivesOf = () => undefined): Promise<CompileResult> {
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
        viewCalls(setup, givesOf),
        {
          name: 'view',
          setup(build) {
            build.onResolve({ filter: /^view$/ }, () => ({ path: 'view', namespace: 'view' }));
            build.onLoad({ filter: /.*/, namespace: 'view' }, () => ({ contents: source, loader: 'tsx', resolveDir: ROOT }));
            // The view's own imports follow the same rule as when it was
            // checked: React, the setup's libraries and, when it has them, calls. No files. What those
            // libraries import themselves is theirs.
            build.onResolve({ filter: /.*/ }, (args) => {
              if (args.namespace !== 'view') {
                return undefined;
              }
              const { modules, calls } = viewImports(setup);
              const reason = importRefusal(args.path, ROOT, { kind: 'view', modules, calls });
              return reason ? { errors: [{ text: reason }] } : undefined;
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
