import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { fixedClock, stamped } from '../src/index.ts';

describe('stamped', () => {
  test('puts the date, time and zone ahead of the message, in the user\'s zone', () => {
    const clock = fixedClock('2026-12-12T19:30:00Z', 'America/Los_Angeles');
    assert.equal(stamped('will it rain tomorrow?', clock), '(Now: Saturday, December 12, 2026 at 11:30, America/Los_Angeles.)\nwill it rain tomorrow?');
  });

  test('the same moment can be a different day in another zone', () => {
    const clock = fixedClock('2026-12-12T19:30:00Z', 'Asia/Tokyo');
    assert.match(stamped('hi', clock), /^\(Now: Sunday, December 13, 2026 at 04:30, Asia\/Tokyo\.\)/);
  });
});
