import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { endsMidThought, isPhantom, spokenAnswer } from '../src/voice/rules.ts';

const APPROVAL = [
  { id: 'once', label: 'Allow once' },
  { id: 'always', label: 'Always' },
  { id: 'no', label: 'Deny' },
];

describe('spoken answers', () => {
  test('a short yes, no or always answers an approval', () => {
    assert.equal(spokenAnswer('Yes.', APPROVAL), 'once');
    assert.equal(spokenAnswer("Don't.", APPROVAL), 'no');
    assert.equal(spokenAnswer('always allow', APPROVAL), 'always');
  });

  test('a longer reply is a message, not an approval', () => {
    assert.equal(spokenAnswer('yes, and also check the disks', APPROVAL), undefined);
  });

  test("an agent's choice by number or by label", () => {
    const options = [
      { id: 'a', label: 'Red' },
      { id: 'b', label: 'Blue' },
    ];
    assert.equal(spokenAnswer('option two', options), 'b');
    assert.equal(spokenAnswer('Red!', options), 'a');
  });
});

describe('pauses and phantoms', () => {
  test('words that leave a sentence unfinished', () => {
    assert.equal(endsMidThought('compare NVDA with'), true);
    assert.equal(endsMidThought('compare NVDA with AMD'), false);
  });

  test('what Whisper hears in silence', () => {
    assert.equal(isPhantom(' Thank you. '), true);
    assert.equal(isPhantom('[BLANK_AUDIO]'), true);
    assert.equal(isPhantom('thank you for the summary'), false);
  });
});
