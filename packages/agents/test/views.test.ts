import assert from 'node:assert/strict';
import { test } from 'node:test';
import { render } from '../../../evals/authoring/render.ts';
import { compileView } from '../src/views.ts';

// Views are written as React and built with preact/compat.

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
