/// <reference lib="dom" />
// (DOM types are for the functions passed to page.evaluate, which run in Chrome.)
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import type { Observable, Subscription } from 'rxjs';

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
	/** What is drawn, measured in the browser. Missing in runs before 2026-12-13. */
	marks?: Mark[];
	/** Colours of visible text, as "r,g,b". Missing in runs before 2026-12-13. */
	textColors?: string[];
	/** For a view that was driven: what it showed at each named moment. */
	snapshots?: Record<string, Snapshot>;
	/** For a view that was driven: how many times it opened each capability. */
	opened?: Record<string, number>;
	/** For a view that was driven: steps that found nothing to act on. */
	missed?: string[];
	/** For a view that was driven: errors nothing in the view caught, such as a rejected call in a handler. */
	uncaught?: string[];
	/** For a view that was driven: each confirm(), alert() or prompt() it raised. All are dismissed, as the app's frame does. */
	dialogs?: string[];
};

/** What a driven view showed at one moment. */
export type Snapshot = {
	text: string;
	/** The text of each disabled button. */
	disabled: string[];
	/** The value of each input, in order. */
	inputs: string[];
};

/**
 * One thing a user does to a view, or a moment to look at it.
 * - `click`: the button whose text matches, or else the smallest element whose text does.
 * - `slide`: the first slider, clicked at this fraction of its width.
 */
export type Step = { wait: number } | { click: string } | { slide: number } | { snapshot: string };

/** Opens what a view calls: the agents package's ViewCall, without the labels. */
type Call = (name: string, input: unknown) => Observable<unknown>;

/**
 * A drawn shape. `line`: an unfilled SVG path or polyline, with how many
 * different heights 24 points along it reach (a flat line has 1). `shape`: a
 * filled SVG shape, or an empty HTML element with a background (a bar). Colours
 * are "r,g,b".
 */
export type Mark =
	| { kind: 'line'; heights: number; color: string }
	| { kind: 'shape'; width: number; height: number; color: string };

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
	await (await open?.catch(() => undefined))?.close().catch(() => { });
}

/**
 * What is on screen, measured in the page. Plain JavaScript in a string: a
 * function would be transpiled by tsx, which adds helpers the page lacks.
 */
const MEASURE = `(() => {
  const root = document.getElementById('root') || document.body;
  const parts = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement && node.parentElement.closest('style, script')) continue;
    parts.push(node.textContent || '');
  }
  // "r,g,b", or undefined for no colour or a transparent one. Any CSS colour
  // (Tailwind's are oklch) is painted on one pixel and read back as RGB.
  const pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const colorOf = (css) => {
    if (!css || css === 'none' || css === 'transparent') return undefined;
    pixel.clearRect(0, 0, 1, 1);
    pixel.fillStyle = '#000';
    pixel.fillStyle = css;
    pixel.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data;
    return a === 0 ? undefined : r + ',' + g + ',' + b;
  };
  const marks = [];
  for (const svg of root.querySelectorAll('svg')) {
    const box = svg.getBoundingClientRect();
    if (box.width < 40 && box.height < 40) continue; // an icon
    for (const el of svg.querySelectorAll('path, polyline, polygon, rect, circle')) {
      if (el.closest('defs, clipPath, mask')) continue;
      const style = getComputedStyle(el);
      const fill = colorOf(style.fill);
      const stroke = colorOf(style.stroke);
      const shapeBox = el.getBoundingClientRect();
      if (!fill && stroke && (el.tagName === 'path' || el.tagName === 'polyline')) {
        const length = el.getTotalLength();
        if (length < 30) continue;
        const ys = new Set();
        for (let i = 0; i <= 23; i++) ys.add(Math.round(el.getPointAtLength((length * i) / 23).y));
        marks.push({ kind: 'line', heights: ys.size, color: stroke });
      } else if (fill && shapeBox.width * shapeBox.height >= 4 && shapeBox.width < box.width * 0.98) {
        marks.push({ kind: 'shape', width: Math.round(shapeBox.width), height: Math.round(shapeBox.height), color: fill });
      }
    }
  }
  // HTML bars: empty elements with a background.
  for (const el of root.querySelectorAll('div, span')) {
    if (el.children.length || (el.textContent || '').trim()) continue;
    const style = getComputedStyle(el);
    // A gradient counts too, coloured by its first stop.
    const firstStop = /rgba?\\([^)]*\\)/.exec(style.backgroundImage || '');
    const color = colorOf(style.backgroundColor) || (firstStop ? colorOf(firstStop[0]) : undefined);
    const elBox = el.getBoundingClientRect();
    if (color && elBox.width >= 1 && elBox.height >= 1) marks.push({ kind: 'shape', width: Math.round(elBox.width), height: Math.round(elBox.height), color });
  }
  const textColors = new Set();
  for (const el of root.querySelectorAll('*')) {
    if ([...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent || '').trim())) {
      const color = colorOf(getComputedStyle(el).color);
      if (color) textColors.add(color);
    }
  }
  return { text: parts.join(' ').replace(/\\s+/g, ' ').trim(), html: root.innerHTML, marks, textColors: [...textColors] };
})()`;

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
		// Drawn once #root has content; then a moment for effects and layout, and
		// longer for a Recharts chart, whose shapes animate in (a pie's labels
		// only appear when it has, after about 1.9 s).
		await page.waitForFunction(() => (document.getElementById('root')?.childNodes.length ?? 0) > 0, { timeout: 3000 }).catch(() => { });
		const animated = await page.evaluate(() => document.querySelector('.recharts-wrapper') !== null);
		await new Promise((resolve) => setTimeout(resolve, animated ? 2500 : 300));
		const { text, html, marks, textColors } = (await page.evaluate(MEASURE)) as Omit<Rendered, 'error'>;
		const error = errors[0] ?? /View error: ([^<]*)/.exec(html)?.[1];
		return { text, html, marks, textColors, ...(error ? { error } : {}) };
	} finally {
		await page.close().catch(() => { });
		await rm(dir, { recursive: true, force: true }).catch(() => { });
	}
}

const shapesOf = (marks: Mark[]) => marks.filter((m): m is Extract<Mark, { kind: 'shape' }> => m.kind === 'shape');

/** Lines that rise and fall over at least `min(n, 3)` heights: they follow different values. */
export const varyingLines = (marks: Mark[], n: number) =>
	marks.filter((m): m is Extract<Mark, { kind: 'line' }> => m.kind === 'line' && m.heights >= Math.min(n, 3));

/**
 * Bars: shapes of one thickness (one width, or one height), for at least half
 * of the `n` values (a value of 0 draws no bar), whose lengths differ at least
 * `min(n, 3)` ways. Bars all the same length aren't showing different values.
 */
export function barsFollow(marks: Mark[], n: number): boolean {
	const shapes = shapesOf(marks);
	for (const [thickness, length] of [['width', 'height'], ['height', 'width']] as const) {
		const byThickness = new Map<number, number[]>();
		for (const shape of shapes) byThickness.set(shape[thickness], [...(byThickness.get(shape[thickness]) ?? []), shape[length]]);
		for (const lengths of byThickness.values()) {
			if (lengths.length >= Math.max(2, Math.ceil(n / 2)) && new Set(lengths).size >= Math.min(n, 3)) return true;
		}
	}
	return false;
}

/** Slices (a pie, a donut): at least `n` shapes, of different sizes and colours. */
function slicesFollow(marks: Mark[], n: number): boolean {
	const shapes = shapesOf(marks);
	const want = Math.min(n, 3);
	return shapes.length >= n && new Set(shapes.map((s) => s.color)).size >= want && new Set(shapes.map((s) => s.width * s.height)).size >= want;
}

/** How many data series are drawn: varying lines of different colours, plus one for a set of bars. */
export function seriesCount(marks: Mark[], n: number): number {
	return new Set(varyingLines(marks, n).map((line) => line.color)).size + (barsFollow(marks, n) ? 1 : 0);
}

/** What's wrong with a chart of `n` different values, or nothing. Uses what was measured when the run has it. */
export function chartProblem(view: Rendered, n: number): string | undefined {
	if (!view.marks) return legacyChartProblem(view.html, n);
	if (/<canvas\b/.test(view.html)) return undefined; // drawn, but not readable here
	if (varyingLines(view.marks, n).length || barsFollow(view.marks, n) || slicesFollow(view.marks, n)) return undefined;
	if (!view.marks.length) return 'the view is not a chart';
	return `its marks don't follow the data (${n} different values)`;
}

/** "r,g,b" is clearly red, or clearly green. */
export const isRed = (color: string) => {
	const [r, g, b] = color.split(',').map(Number) as [number, number, number];
	return r >= 150 && g < 120 && b < 120;
};
export const isGreen = (color: string) => {
	const [r, g, b] = color.split(',').map(Number) as [number, number, number];
	return g >= 120 && r < 150 && g > b;
};

/**
 * For runs saved before marks were measured. Canvas can't
 * be read, and neither can an SVG line, so they pass as drawn. For SVG rects and for styled bars (elements
 * with a background and a width or height), the bars must not mostly be the
 * same size: a chart of different values whose bars are equal (all full, all
 * empty, sizes without units) isn't showing the data.
 */
function legacyChartProblem(html: string, n: number): string | undefined {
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

/** Where to click for a step, in the page: the centre of a button or element whose text matches, or a point along the first slider. */
const FIND = `(step) => {
  const centre = (el, across) => {
    const box = el.getBoundingClientRect();
    return box.width && box.height ? { x: box.left + box.width * across, y: box.top + box.height / 2 } : null;
  };
  if (step.slide !== undefined) {
    const slider = document.querySelector('input[type=range]');
    return slider ? centre(slider, step.slide) : null;
  }
  const wanted = new RegExp(step.click, 'i');
  const label = (el) => (el.value && el.tagName === 'INPUT' ? el.value : el.textContent || '').trim();
  const button = [...document.querySelectorAll('button, [role=button], input[type=button], input[type=submit]')].find((el) => wanted.test(label(el)));
  if (button) return centre(button, 0.5);
  const holders = [...document.querySelectorAll('#root *')].filter((el) => wanted.test(el.textContent || ''));
  const smallest = holders.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length)[0];
  return smallest ? centre(smallest, 0.5) : null;
}`;

const SNAPSHOT = `(() => {
  const root = document.getElementById('root') || document.body;
  return {
    text: (root.innerText || root.textContent || '').replace(/\\s+/g, ' ').trim(),
    disabled: [...root.querySelectorAll('button:disabled, input[type=button]:disabled, input[type=submit]:disabled')].map((el) => (el.textContent || el.value || '').trim()),
    inputs: [...root.querySelectorAll('input, select, textarea')].map((el) => String(el.value)),
  };
})()`;

/**
 * Renders a view that calls capabilities, and uses it as a person would:
 * `feed` reaches it value by value, `call` answers what it opens, and `steps`
 * click through it. Everything it opened is closed at the end.
 */
export async function renderLive(viewHtml: string, feed: Observable<unknown>, call: Call, steps: readonly Step[]): Promise<Rendered> {
	const dir = await mkdtemp(join(tmpdir(), 'ajit-view-'));
	const page = await (await launch()).newPage();
	const open = new Map<number, Subscription>();
	const opened: Record<string, number> = {};
	const uncaught: string[] = [];
	const missed: string[] = [];
	const snapshots: Record<string, Snapshot> = {};
	const dialogs: string[] = [];
	let closed = false;
	const post = (message: object) => {
		if (!closed) {
			page.evaluate((m: object) => postMessage(m, '*'), message).catch(() => { });
		}
	};
	let feeding: Subscription | undefined;
	try {
		page.on('pageerror', (err) => uncaught.push(err instanceof Error ? err.message : String(err)));
		// The app's frame is sandboxed without allow-modals: confirm() answers false and alert() shows nothing.
		page.on('dialog', (dialog) => {
			dialogs.push(dialog.type());
			dialog.dismiss().catch(() => { });
		});
		await page.exposeFunction('__ajitCall', (json: string) => {
			const message = JSON.parse(json) as { type: 'call-open' | 'call-close'; id: number; name: string; input?: unknown };
			if (message.type === 'call-close') {
				open.get(message.id)?.unsubscribe();
				open.delete(message.id);
				return;
			}
			const { id, name } = message;
			opened[name] = (opened[name] ?? 0) + 1;
			open.set(
				id,
				call(name, message.input).subscribe({
					next: (value) => post({ type: 'call-value', id, value }),
					error: (err) => (open.delete(id), post({ type: 'call-error', id, error: err instanceof Error ? err.message : String(err) })),
					complete: () => (open.delete(id), post({ type: 'call-end', id })),
				}),
			);
		});
		await page.evaluateOnNewDocument(`addEventListener('message', (event) => {
  const message = event.data;
  if (message && (message.type === 'call-open' || message.type === 'call-close')) window.__ajitCall(JSON.stringify(message));
});`);
		const file = join(dir, 'view.html');
		await writeFile(file, viewHtml);
		await page.goto(pathToFileURL(file).href, { waitUntil: 'load', timeout: 15_000 });
		feeding = feed.subscribe({
			next: (value) => post({ type: 'value', value }),
			error: (err) => post({ type: 'status', status: 'error', error: err instanceof Error ? err.message : String(err) }),
			complete: () => post({ type: 'status', status: 'done' }),
		});
		await page.waitForFunction(() => (document.getElementById('root')?.childNodes.length ?? 0) > 0, { timeout: 3000 }).catch(() => { });
		for (const step of steps) {
			if ('wait' in step) {
				await new Promise((resolve) => setTimeout(resolve, step.wait));
			} else if ('snapshot' in step) {
				snapshots[step.snapshot] = (await page.evaluate(SNAPSHOT)) as Snapshot;
			} else {
				const point = (await page.evaluate(`(${FIND})(${JSON.stringify(step)})`)) as { x: number; y: number } | null;
				if (point) {
					await page.mouse.click(point.x, point.y);
				} else {
					missed.push('click' in step ? `nothing to click for /${step.click}/` : 'no slider');
				}
			}
		}
		const { text, html, marks, textColors } = (await page.evaluate(MEASURE)) as Omit<Rendered, 'error'>;
		const error = /View error: ([^<]*)/.exec(html)?.[1];
		return { text, html, marks, textColors, snapshots, opened, missed, uncaught, dialogs, ...(error ? { error } : {}) };
	} finally {
		closed = true;
		feeding?.unsubscribe();
		for (const subscription of open.values()) {
			subscription.unsubscribe();
		}
		await page.close().catch(() => { });
		await rm(dir, { recursive: true, force: true }).catch(() => { });
	}
}
