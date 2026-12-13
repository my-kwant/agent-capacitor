/// <reference lib="dom" />
// (DOM types are for the functions passed to page.evaluate, which run in Chrome.)
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer, { type Browser } from 'puppeteer-core';

// Renders a compiled view in headless Chrome (the installed one, through
// puppeteer-core), feeds it values the way the page does (postMessage), and
// returns what is on screen. One browser serves the whole run.

export type Rendered = {
  /** The visible text of the view, whitespace collapsed. */
  text: string;
  /** The rendered markup inside #root. */
  html: string;
  /** A load error, or the view's own "View error: …". */
  error?: string;
};

const CHROME = process.env.AJIT_CHROME || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => existsSync(p)) || 'google-chrome';

let browser: Promise<Browser> | undefined;
const launch = () =>
  (browser ??= puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--disable-gpu', '--no-first-run'] }).catch((err) => {
    browser = undefined;
    throw err;
  }));

/** Closes the shared browser, so the process can exit. */
export async function closeRenderer() {
  const open = browser;
  browser = undefined;
  await (await open?.catch(() => undefined))?.close().catch(() => {});
}

export async function render(viewHtml: string, values: unknown[]): Promise<Rendered> {
  const dir = await mkdtemp(join(tmpdir(), 'ajit-view-'));
  const page = await (await launch()).newPage();
  try {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err instanceof Error ? err.message : String(err)));
    const file = join(dir, 'view.html');
    await writeFile(file, viewHtml);
    await page.goto(pathToFileURL(file).href, { waitUntil: 'load', timeout: 15_000 });
    await page.evaluate((values: unknown[]) => {
      for (const value of values) postMessage({ type: 'value', value }, '*');
      postMessage({ type: 'status', status: 'done' }, '*');
    }, values);
    // Drawn once #root has content; then a moment for effects and layout.
    await page.waitForFunction(() => (document.getElementById('root')?.childNodes.length ?? 0) > 0, { timeout: 3000 }).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 300));
    const { text, html } = await page.evaluate(() => {
      const root = document.getElementById('root') ?? document.body;
      const parts: string[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement?.closest('style, script')) continue;
        parts.push(node.textContent ?? '');
      }
      return { text: parts.join(' ').replace(/\s+/g, ' ').trim(), html: root.innerHTML };
    });
    const error = errors[0] ?? /View error: ([^<]*)/.exec(html)?.[1];
    return { text, html, ...(error ? { error } : {}) };
  } finally {
    await page.close().catch(() => {});
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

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
