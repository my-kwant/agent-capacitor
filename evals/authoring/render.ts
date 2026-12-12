import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

// Renders a compiled view in headless Chrome, feeds it values the way the page
// does (postMessage), and returns what is on screen. No dependency: it uses the
// installed browser's --dump-dom.

export type Rendered = {
  /** The visible text of the view, whitespace collapsed. */
  text: string;
  /** The rendered markup inside #root. */
  html: string;
  /** A load error, or the view's own "View error: …". */
  error?: string;
};

const CHROME = process.env.AJIT_CHROME || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => existsSync(p)) || 'google-chrome';

/** Runs first, so errors thrown while the view's script loads are caught. */
const CATCH = `<script>addEventListener('error', (e) => { document.documentElement.setAttribute('data-error', String(e.message)); });</script>`;

const feed = (values: unknown[]) =>
  `<script>setTimeout(() => { for (const value of ${JSON.stringify(values).replace(/<\//g, '<\\/')}) postMessage({ type: 'value', value }, '*'); postMessage({ type: 'status', status: 'done' }, '*'); }, 20);</script>`;

export async function render(viewHtml: string, values: unknown[]): Promise<Rendered> {
  const dir = await mkdtemp(join(tmpdir(), 'ajit-view-'));
  try {
    const page = viewHtml.replace('<head>', `<head>${CATCH}`).replace('</body>', `${feed(values)}</body>`);
    const file = join(dir, 'view.html');
    await writeFile(file, page);
    const { stdout } = await promisify(execFile)(
      CHROME,
      ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', `--user-data-dir=${join(dir, 'profile')}`, '--virtual-time-budget=3000', '--dump-dom', `file://${file}`],
      { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 },
    );
    const error = /data-error="([^"]*)"/.exec(stdout)?.[1];
    const root = /<div id="root">([\s\S]*?)<\/div>\s*<script/.exec(stdout)?.[1] ?? stdout;
    const text = decode(root.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    const viewError = /View error: ([^<]*)/.exec(root)?.[1];
    return { text, html: root, ...(error || viewError ? { error: decode(error ?? viewError!) } : {}) };
  } finally {
    // Chrome can still be writing its profile as it exits: retry, and never fail a run over a temp folder.
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');

/**
 * What's wrong with a chart of `n` different values, or nothing. Canvas can't
 * be read, and neither can an SVG line, so they pass as drawn. For SVG rects and for styled bars (elements
 * with a background and a width or height), the bars must not mostly be the
 * same size: a chart of different values whose bars are equal (all full, all
 * empty, sizes without units) isn't showing the data.
 */
export function chartProblem(html: string, n: number): string | undefined {
  if (/<canvas\b/.test(html)) return undefined;
  // A line or a scatter: drawn, but not readable here.
  if (/<svg\b/.test(html) && /<(polyline|path|circle)\b/.test(html) && !/<rect\b[^>]*\bheight="[\d.]+"/.test(html)) return undefined;
  const sizes = (dim: 'width' | 'height') => {
    const rects = [...html.matchAll(/<rect\b[^>]*>/g)].map((m) => Number(new RegExp(`\\b${dim}="([\\d.]+)`).exec(m[0])?.[1])).filter((x) => !Number.isNaN(x));
    const bars = [...html.matchAll(/style="([^"]*)"/g)]
      .map((m) => m[1]!)
      .filter((s) => /background/.test(s))
      .map((s) => Number(new RegExp(`(?:^|[;\\s])${dim}:\\s*([\\d.]+)(px|%)`).exec(s)?.[1]))
      .filter((x) => !Number.isNaN(x));
    return [...rects, ...bars];
  };
  const best = [sizes('width'), sizes('height')].sort((a, b) => new Set(b).size - new Set(a).size)[0]!;
  if (best.length < n && !/<svg\b/.test(html)) return 'the view is not a chart';
  const distinct = new Set(best).size;
  return distinct < Math.min(n, 3) ? `its bars don't follow the data (${distinct} different sizes for ${n} different values)` : undefined;
}
