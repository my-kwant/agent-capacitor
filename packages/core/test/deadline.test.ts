import assert from 'node:assert/strict';
import { test } from 'node:test';
import { finished, initialState, paused, remainingAt, resumed, started, withLimit } from '../src/deadline.ts';

// The transitions are pure, so each test walks a deadline through its phases
// with made-up clock times instead of waiting on real timers.

test('time spent paused does not count', () => {
  const counting = started(initialState(1000), 0);
  const pausedAt300 = paused(counting, 300);
  const resumedAt5000 = resumed(pausedAt300, 5000);
  assert.deepEqual(resumedAt5000, { kind: 'counting', limitMs: 1000, remainingMs: 700, countingSince: 5000 });
});

test('overlapping pauses resume only when the last one ends', () => {
  const twicePaused = paused(paused(started(initialState(1000), 0), 100), 200);
  assert.equal(twicePaused.kind, 'paused');

  const oncePaused = resumed(twicePaused, 300);
  assert.equal(oncePaused.kind, 'paused');

  const counting = resumed(oncePaused, 400);
  assert.deepEqual(counting, { kind: 'counting', limitMs: 1000, remainingMs: 900, countingSince: 400 });
});

test('a new limit keeps the time already spent', () => {
  const counting = started(initialState(1000), 0);
  const longer = withLimit(counting, 5000, 400);
  assert.deepEqual(longer, { kind: 'counting', limitMs: 5000, remainingMs: 4600, countingSince: 400 });

  const shorter = withLimit(paused(counting, 400), 200, 999);
  assert.deepEqual(shorter, { kind: 'paused', limitMs: 200, remainingMs: -200, openPauses: 1 });
});

test('a finished deadline ignores every later transition', () => {
  const done = finished(started(initialState(1000), 0));
  assert.deepEqual(started(done, 1), done);
  assert.deepEqual(paused(done, 1), done);
  assert.deepEqual(resumed(done, 1), done);
  assert.deepEqual(withLimit(done, 50, 1), done);
});

test('what is left counts time spent counting, not time spent paused', () => {
  let state = started(initialState(1000), 0);
  assert.equal(remainingAt(state, 300), 700);
  state = paused(state, 300);
  assert.equal(remainingAt(state, 900), 700);
  state = resumed(state, 900);
  assert.equal(remainingAt(state, 1000), 600);
  assert.equal(remainingAt(finished(state), 1000), 0);
});
