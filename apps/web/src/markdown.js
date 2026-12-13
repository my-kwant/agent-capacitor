// The markdown agents write in replies, parsed into plain data the page turns
// into elements with textContent only, so no reply can inject HTML.
//
// A classic script, not a module: the page renders lines as soon as its event
// stream opens, before any module would have loaded. It defines one global,
// parseMarkdown, and the tests load it the same way.
//
// Covered: paragraphs, # headings, - and 1. lists, | tables |, ``` fences,
// **bold**, *italic*, `code`. Links show as their text and address, never as
// a link: a click would send whatever the agent put in the address to another
// host, which is the exfiltration policy asks about.

/**
 * @typedef {{ kind: 'text' | 'strong' | 'em' | 'code', text: string }} Inline
 * @typedef {{ kind: 'paragraph', inlines: Inline[] }
 *   | { kind: 'heading', level: number, inlines: Inline[] }
 *   | { kind: 'list', ordered: boolean, items: Inline[][] }
 *   | { kind: 'table', header: Inline[][], rows: Inline[][][] }
 *   | { kind: 'code', text: string }} Block
 */

const INLINE = /(\*\*[^*\n]+?\*\*|`[^`\n]+`|\*[^*\s][^*\n]*?\*|\[[^\]\n]+\]\([^)\s]+\))/g;
const BULLET = /^\s*[-*•]\s+/;
const NUMBERED = /^\s*\d+[.)]\s+/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** One line of text → its inline pieces. */
function parseInline(text) {
  /** @type {Inline[]} */
  const inlines = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > last) inlines.push({ kind: 'text', text: text.slice(last, match.index) });
    const token = match[0];
    if (token.startsWith('**')) {
      inlines.push({ kind: 'strong', text: token.slice(2, -2) });
    } else if (token.startsWith('`')) {
      inlines.push({ kind: 'code', text: token.slice(1, -1) });
    } else if (token.startsWith('[')) {
      const close = token.indexOf('](');
      inlines.push({ kind: 'text', text: `${token.slice(1, close)} (${token.slice(close + 2, -1)})` });
    } else {
      inlines.push({ kind: 'em', text: token.slice(1, -1) });
    }
    last = match.index + token.length;
  }
  if (last < text.length) inlines.push({ kind: 'text', text: text.slice(last) });
  return inlines;
}

function isTableRow(line) {
  return line.trim().startsWith('|');
}

function tableCells(line) {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => parseInline(cell.trim()));
}

/** A reply → its blocks. */
function parseMarkdown(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  /** @type {Block[]} */
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const current = lines[i];

    if (current.trim() === '') {
      i++;
      continue;
    }

    if (current.trim().startsWith('```')) {
      const body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) body.push(lines[i++]);
      i++; // the closing fence, if there is one
      blocks.push({ kind: 'code', text: body.join('\n') });
      continue;
    }

    const heading = HEADING.exec(current);
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1].length, inlines: parseInline(heading[2]) });
      i++;
      continue;
    }

    // A table needs its rule line; a lone line starting with | is a paragraph.
    if (isTableRow(current) && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1])) {
      const header = tableCells(current);
      const rows = [];
      i += 2;
      while (i < lines.length && isTableRow(lines[i])) rows.push(tableCells(lines[i++]));
      blocks.push({ kind: 'table', header, rows });
      continue;
    }

    if (BULLET.test(current) || NUMBERED.test(current)) {
      const ordered = NUMBERED.test(current);
      const marker = ordered ? NUMBERED : BULLET;
      const items = [];
      while (i < lines.length && marker.test(lines[i])) items.push(parseInline(lines[i++].replace(marker, '')));
      blocks.push({ kind: 'list', ordered, items });
      continue;
    }

    // A paragraph runs until a blank line or the start of another block.
    const body = [current];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('```') &&
      !HEADING.test(lines[i]) &&
      !BULLET.test(lines[i]) &&
      !NUMBERED.test(lines[i]) &&
      !(isTableRow(lines[i]) && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1]))
    ) {
      body.push(lines[i++]);
    }
    blocks.push({ kind: 'paragraph', inlines: parseInline(body.join('\n')) });
  }
  return blocks;
}

globalThis.parseMarkdown = parseMarkdown;
