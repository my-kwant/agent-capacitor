import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { PageEvent } from '@ajit/protocol';
import { applyEvent, emptyPage, openPrompts, type Page, queuePlace } from '../src/log.ts';

const fold = (events: PageEvent[], page: Page = emptyPage) => events.reduce(applyEvent, page);
const ask = (id: string): PageEvent => ({
  kind: 'prompt',
  id,
  from: 'system',
  text: `Allow ${id}?`,
  options: [{ id: 'once', label: 'Once' }],
  voice: true,
});

describe('the page log', () => {
  test('lines and notes append, each with its own key', () => {
    const page = fold([
      { kind: 'line', who: 'user', text: 'ls' },
      { kind: 'note', who: 'finance', text: 'running a program' },
    ]);
    assert.deepEqual(
      page.entries.map((entry) => [entry.kind, entry.key]),
      [['line', 0], ['note', 1]],
    );
  });

  test('busy agents are listed once, and leave when done', () => {
    const page = fold([
      { kind: 'busy', who: 'finance', busy: true },
      { kind: 'busy', who: 'finance', busy: true },
      { kind: 'busy', who: 'sysadmin', busy: true },
      { kind: 'busy', who: 'finance', busy: false },
    ]);
    assert.deepEqual(page.busy, ['sysadmin']);
  });

  test('a view ends with its status; values never enter the log', () => {
    const page = fold([
      { kind: 'view', id: 'v1', who: 'finance', title: 'Quotes', html: '<p>' },
      { kind: 'view-value', id: 'v1', value: 1 },
      { kind: 'view-status', id: 'v1', status: 'error', error: 'gone' },
    ]);
    assert.equal(page.entries.length, 1);
    assert.deepEqual(page.entries[0]!.kind === 'view' && page.entries[0]!.state, { kind: 'error', error: 'gone' });
  });

  test('prompts queue oldest first, and leave the queue when answered', () => {
    let page = fold([ask('a'), ask('b'), ask('c')]);
    assert.deepEqual(queuePlace(page, 'a'), { kind: 'answering', waiting: 2 });
    assert.deepEqual(queuePlace(page, 'c'), { kind: 'waiting', place: 2 });

    page = fold([{ kind: 'prompt-done', id: 'a', answer: 'once' }], page);
    assert.deepEqual(
      openPrompts(page).map((entry) => entry.prompt.id),
      ['b', 'c'],
    );
    assert.deepEqual(queuePlace(page, 'a'), { kind: 'settled' });
    assert.deepEqual(page.entries[0]!.kind === 'prompt' && page.entries[0]!.answer, 'once');
  });

  test('clear empties the log but keeps keys unique', () => {
    const page = fold([{ kind: 'line', who: 'user', text: 'one' }]);
    const after = fold([{ kind: 'line', who: 'user', text: 'two' }], applyEvent(page, { kind: 'clear' }));
    assert.deepEqual(
      after.entries.map((entry) => entry.key),
      [1],
    );
  });

  test('notifications stand beside the log, newest first, and a repeat moves up', () => {
    const notify = (id: string, title: string, times = 1): PageEvent => ({ kind: 'notification', id, from: 'finance', title, at: 0, times });
    const page = fold([notify('a', 'one'), notify('b', 'two'), notify('a', 'one again', 2)]);
    assert.deepEqual(page.notifications.map(({ title }) => title), ['one again', 'two']);
    assert.deepEqual(page.entries, []);
    const left = fold([{ kind: 'notifications-gone', ids: ['a'] }], page);
    assert.deepEqual(left.notifications.map(({ title }) => title), ['two']);
  });

  test('a question that waits is never what a key or speech answers', () => {
    const question = (id: string): PageEvent => ({ kind: 'question', id, text: `${id}?`, options: [{ id: 'once', label: 'yes' }], at: 0, until: 1 });
    const page = fold([question('q1'), question('q2'), question('q1')]);
    assert.deepEqual(openPrompts(page), []);
    assert.deepEqual(page.questions.map(({ id }) => id), ['q2', 'q1'], 'sent again, it is still there once');
    assert.deepEqual(fold([{ kind: 'question-gone', id: 'q2' }], page).questions.map(({ id }) => id), ['q1']);
  });
});
