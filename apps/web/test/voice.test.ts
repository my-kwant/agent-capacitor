import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createPauses, endsMidThought, isPhantom, isSpeech, spokenAnswer } from '../src/voice/rules.ts';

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

describe('the pause rules over Silero frames', () => {
  /** Feeds `ms` of speech or silence in 32 ms frames; returns the actions seen. */
  const feed = (pauses: ReturnType<typeof createPauses>, speech: boolean, ms: number) => {
    const actions: string[] = [];
    for (let t = 0; t < ms; t += 32) {
      actions.push(pauses.feed(speech, 32).action);
    }
    return actions;
  };

  test('speech then a long pause: a phrase, then a send', () => {
    const pauses = createPauses();
    const actions = [...feed(pauses, true, 600), ...feed(pauses, false, 1300)];
    assert.equal(actions[0], 'start');
    assert.equal(actions.filter((a) => a === 'phrase').length, 1);
    assert.equal(actions.filter((a) => a === 'send').length, 1);
  });

  test('a cough is dropped, not sent', () => {
    const pauses = createPauses();
    const actions = [...feed(pauses, true, 100), ...feed(pauses, false, 500)];
    assert.ok(actions.includes('drop'));
    assert.ok(!actions.includes('send'));
  });

  test('a sentence that ends mid-thought waits longer', () => {
    const pauses = createPauses();
    feed(pauses, true, 600);
    pauses.setText('compare NVDA with');
    assert.ok(!feed(pauses, false, 1300).includes('send'));
    assert.ok(feed(pauses, false, 1200).includes('send'));
  });

  test('speech goes on through a dip, but needs a clear frame to start', () => {
    assert.equal(isSpeech(0.4, false), false);
    assert.equal(isSpeech(0.4, true), true);
  });
});
