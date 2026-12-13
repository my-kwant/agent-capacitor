import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { runInNewContext } from 'node:vm';

// markdown.js is a classic script that defines one global, as in the page.
const context: { parseMarkdown?: (text: string) => unknown } = {};
runInNewContext(readFileSync(join(import.meta.dirname, '..', 'src', 'markdown.js'), 'utf8'), context);
const parse = context.parseMarkdown!;

/** Compares through JSON: values made in the script's own context have another Object prototype. */
const same = (actual: unknown, expected: unknown) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected);

describe('parseMarkdown', () => {
  test('bold, italic and code inside a paragraph', () => {
    same(parse('**~59.2%** average, *about* `avg-cpu.ts`'), [
      {
        kind: 'paragraph',
        inlines: [
          { kind: 'strong', text: '~59.2%' },
          { kind: 'text', text: ' average, ' },
          { kind: 'em', text: 'about' },
          { kind: 'text', text: ' ' },
          { kind: 'code', text: 'avg-cpu.ts' },
        ],
      },
    ]);
  });

  test('a table, with its rule line dropped', () => {
    same(parse('| Share | Free |\n|---|---|\n| backups | **70 GB** |'), [
      {
        kind: 'table',
        header: [[{ kind: 'text', text: 'Share' }], [{ kind: 'text', text: 'Free' }]],
        rows: [[[{ kind: 'text', text: 'backups' }], [{ kind: 'strong', text: '70 GB' }]]],
      },
    ]);
  });

  test('headings, lists and paragraphs split where they start', () => {
    const blocks = parse('## Catalysts\n- **Mon:** Oracle\n- **Thu:** Micron\nThe tells.') as { kind: string }[];
    same(
      blocks.map((b) => b.kind),
      ['heading', 'list', 'paragraph'],
    );
  });

  test('HTML stays text', () => {
    same(parse('<img src=x onerror=alert(1)>'), [{ kind: 'paragraph', inlines: [{ kind: 'text', text: '<img src=x onerror=alert(1)>' }] }]);
  });

  test('a link shows its address and is never a link', () => {
    same(parse('[Reuters](https://example.com/?q=secret)'), [
      { kind: 'paragraph', inlines: [{ kind: 'text', text: 'Reuters (https://example.com/?q=secret)' }] },
    ]);
  });

  test('a fenced block keeps its text as it is', () => {
    same(parse('```\n**not bold**\n```'), [{ kind: 'code', text: '**not bold**' }]);
  });

  test('a line starting with | but no rule is a paragraph', () => {
    const blocks = parse('| just a pipe') as { kind: string }[];
    assert.equal(blocks[0]!.kind, 'paragraph');
  });
});
