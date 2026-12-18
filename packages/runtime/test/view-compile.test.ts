import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { closeRenderer, render } from '../../../evals/authoring/render.ts';
import { compileView } from '../src/view-compile.ts';

// Views are written as React and built with preact/compat.

after(closeRenderer);

const COUNTER = `import { useState, useMemo } from 'react';
export default function View({ values }: { values: { n: number }[] }) {
  const [open] = useState(true);
  const total = useMemo(() => values.reduce((s, v) => s + v.n, 0), [values]);
  return open ? <div><div id="bar" style={{ width: 40, height: 8 }} />total {total}</div> : null;
}`;

test('a React view builds and renders, with px added to numeric styles', async () => {
  const built = await compileView(COUNTER);
  assert.ok(built.ok, built.ok ? '' : built.errors);
  const page = await render(built.html, [{ n: 2 }, { n: 5 }]);
  assert.equal(page.error, undefined);
  assert.match(page.text, /total 7/);
  assert.match(page.html, /width: 40px/);
});

test('a view may import nothing but React', async () => {
  const built = await compileView(`import x from 'lodash';\nexport default () => <div>{String(x)}</div>;`);
  assert.ok(!built.ok && /only import "react"/.test(built.errors));
});

test('a view importing ViewProps from react builds: the import is only a type', async () => {
  const built = await compileView(`import { useState, ViewProps } from 'react';\nexport default function V({ values }: ViewProps) { const [n] = useState(values.length); return <div>count {n}</div>; }`);
  assert.ok(built.ok, built.ok ? '' : built.errors);
  const page = await render(built.html, [1, 2]);
  assert.equal(page.error, undefined);
});

const BARS = `import { BarChart, Bar, Cell } from 'recharts';
export default function V({ latest }: { latest?: { v: number }[] }) {
  if (!latest) return <div>loading</div>;
  return <BarChart width={300} height={100} data={latest}><Bar dataKey="v">{latest.map((d, i) => <Cell key={i} fill="#57ab5a" />)}</Bar></BarChart>;
}`;

test('recharts is refused unless the setup allows it', async () => {
  const built = await compileView(BARS);
  assert.ok(!built.ok);
  assert.match(built.errors, /Views may only import "react", "a-jit", "caps\/<group>\/<name>", not "recharts"/);
});

test('on React, recharts draws its bars, coloured cells included', async () => {
  const built = await compileView(BARS, { runtime: 'react', libraries: ['recharts'], calls: 'none' });
  assert.ok(built.ok, built.ok ? '' : built.errors);
  const page = await render(built.html, [[{ v: 1 }, { v: 3 }, { v: 2 }]]);
  assert.equal(page.error, undefined);
  assert.equal(page.html.match(/recharts-rectangle/g)?.length, 3);
});

test('with tailwind, the classes a view names get their CSS', async () => {
  const built = await compileView(`export default () => <div className="text-emerald-400 p-2">hi</div>;`, { runtime: 'preact', libraries: ['tailwind'], calls: 'none' });
  assert.ok(built.ok, built.ok ? '' : built.errors);
  assert.match(built.html, /\.text-emerald-400\s*\{/);
  assert.match(built.html, /\.p-2\s*\{/);
  assert.doesNotMatch(built.html, /\.bg-red-500/);
});
