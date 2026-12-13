import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import * as esbuild from 'esbuild';
import { BUNDLE_OPTIONS } from '../src/build.ts';

// AgentText, bundled the way the page is (React on Preact) and rendered to a string.
const ENTRY = `
import { render } from 'preact-render-to-string';
import { createElement } from 'react';
import { AgentText } from './src/components/AgentText.tsx';
export const html = (text) => render(createElement(AgentText, { text }));
`;

const bundle = await esbuild.build({
  ...BUNDLE_OPTIONS,
  stdin: { contents: ENTRY, resolveDir: join(import.meta.dirname, '..'), loader: 'tsx' },
  format: 'esm',
  platform: 'node',
});
const { html } = (await import(`data:text/javascript,${encodeURIComponent(bundle.outputFiles[0]!.text)}`)) as {
  html: (text: string) => string;
};

/** The rendered markdown inside the wrapper. */
const inner = (text: string) => html(text).replace(/^<div class="text md">/, '').replace(/<\/div>$/, '');

describe('AgentText', () => {
  test('bold, italic and code inside a paragraph', () => {
    assert.equal(inner('**~59.2%** average, *about* `avg-cpu.ts`'), '<p><strong>~59.2%</strong> average, <em>about</em> <code>avg-cpu.ts</code></p>');
  });

  test('a table, with its rule line dropped', () => {
    const out = inner('| Share | Free |\n|---|---|\n| backups | **70 GB** |');
    assert.match(out, /<table>/);
    assert.match(out, /<th>Share<\/th>/);
    assert.match(out, /<td><strong>70 GB<\/strong><\/td>/);
    assert.doesNotMatch(out, /---/);
  });

  test('headings, lists and paragraphs', () => {
    const out = inner('## Catalysts\n- **Mon:** Oracle\n- **Thu:** Micron\n\nThe tells.');
    assert.match(out, /^<h2>Catalysts<\/h2>/);
    assert.match(out, /<ul>[\s\S]*<li><strong>Mon:<\/strong> Oracle<\/li>/);
    assert.match(out, /<p>The tells.<\/p>$/);
  });

  test('HTML stays text', () => {
    const out = inner('<img src=x onerror=alert(1)> and <script>alert(2)</script>');
    assert.doesNotMatch(out, /<img|<script/);
    assert.match(out, /&lt;img src=x onerror=alert\(1\)>/);
  });

  test('a link shows its address and is never a link', () => {
    assert.equal(inner('[Reuters](https://example.com/?q=secret)'), '<p><span>Reuters (https://example.com/?q=secret)</span></p>');
  });

  test('a bare address shows once', () => {
    assert.equal(inner('see https://example.com/a'), '<p>see <span>https://example.com/a</span></p>');
  });

  test('a javascript: link is no link either', () => {
    assert.doesNotMatch(inner('[click](javascript:alert(1))'), /<a|href/);
  });

  test('a fenced block keeps its text as it is', () => {
    assert.equal(inner('```\n**not bold**\n```'), '<pre><code>**not bold**\n</code></pre>');
  });
});
