import type { Option } from '@ajit/protocol';

// Spoken input: the pause rules, answer matching and WAV encoding. No DOM here,
// so the rules can be tested without a microphone; voice/microphone.ts wires them up.

/** The hard rules. Times are milliseconds of continuous silence. */
export const RULES = {
  /** Speech must last this long to count, so a cough or a click isn't a message. */
  minSpeech: 250,
  /** A pause this long ends a phrase: the words so far are transcribed and shown. */
  phrase: 400,
  /** A pause this long sends the message. */
  send: 1200,
  /** ...unless the words so far end mid-thought ("and", "compare NVDA with"); then this long. */
  sendAfterTrailing: 2400,
  /** An utterance this long is sent whatever the pauses. */
  maxUtterance: 30000,
  /** Audio kept from before speech starts, so the first syllable isn't cut. */
  preRoll: 300,
  /**
   * Silero's probability that a frame is speech. Speech starts above
   * `speechStarts` and goes on while above `speechContinues`, so a dip mid-word
   * isn't a pause. Silero's authors set the second 0.15 below the first.
   */
  speechStarts: 0.5,
  speechContinues: 0.35,
};

/** Whether a frame is speech, given Silero's probability and whether speech is under way. */
export function isSpeech(probability: number, speaking: boolean, rules = RULES): boolean {
  return probability > (speaking ? rules.speechContinues : rules.speechStarts);
}

/** Words that leave a sentence unfinished. */
const TRAILING = /(\b(and|or|but|with|to|the|a|an|of|for|then|also|versus|vs|like|about|from|in|on|at|is|are|my|um|uh|er)|,|-)\s*$/i;
export const endsMidThought = (text: string): boolean => TRAILING.test(text.trim());

/** What Whisper tends to "hear" in silence or noise. */
const PHANTOM = /^\s*(thank you\.?|thanks( for watching)?\.?|you\.?|bye\.?|\.+|\[.*\]|\(.*\)|♪+)\s*$/i;
export const isPhantom = (text: string): boolean => !text.trim() || PHANTOM.test(text);

/**
 * Follows whether each audio frame is speech and decides when a phrase ends
 * and when the message is sent. Call feed() for every frame; it returns what to do.
 *
 * Actions: 'idle', 'start' (speech began), 'speaking', 'phrase' (transcribe
 * what's there), 'countdown' (send in `remaining` ms unless speech resumes),
 * 'send', 'drop' (too short to be speech).
 */
export type PauseStep =
  | { action: 'idle' | 'start' | 'speaking' | 'phrase' | 'send' | 'drop' }
  | { action: 'countdown'; remaining: number };

export type Pauses = {
  readonly speaking: boolean;
  setText(text: string): void;
  reset(): void;
  feed(speech: boolean, ms: number): PauseStep;
};

export function createPauses(rules = RULES): Pauses {
  let speaking = false;
  let spoken = 0; // ms of speech in this utterance
  let silence = 0;
  let length = 0;
  let phrased = false;
  let text = ''; // the latest transcript of this utterance

  const pauses: Pauses = {
    get speaking() {
      return speaking;
    },
    /** The latest transcript, which decides between the two send pauses. */
    setText(t: string) {
      text = t;
    },
    reset() {
      speaking = false;
      spoken = silence = length = 0;
      phrased = false;
      text = '';
    },
    feed(speech: boolean, ms: number): PauseStep {
      if (!speaking) {
        if (!speech) return { action: 'idle' };
        speaking = true;
        spoken = ms;
        silence = length = 0;
        phrased = false;
        text = '';
        return { action: 'start' };
      }

      length += ms;
      if (speech) {
        spoken += ms;
        silence = 0;
        phrased = false;
      } else {
        silence += ms;
      }
      if (length >= rules.maxUtterance) return finish();
      if (silence < rules.phrase) return { action: 'speaking' };
      if (spoken < rules.minSpeech) {
        pauses.reset();
        return { action: 'drop' };
      }
      if (!phrased) {
        phrased = true;
        return { action: 'phrase' };
      }
      const wait = endsMidThought(text) ? rules.sendAfterTrailing : rules.send;
      if (silence >= wait) return finish();
      return { action: 'countdown', remaining: wait - silence };
    },
  };
  return pauses;

  function finish(): PauseStep {
    speaking = false;
    spoken = silence = length = 0;
    phrased = false;
    return { action: 'send' };
  }
}

/**
 * A spoken answer to a prompt, as one of its option ids, or undefined if the
 * words aren't an answer. Only a short reply counts: "yes, and also check the
 * disks" is a message, not an approval.
 */
export function spokenAnswer(text: string, options: readonly Option[]): string | undefined {
  const words = text.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 4) return undefined;
  const said = words.join(' ');
  const has = (id: string) => options.some((o) => o.id === id);
  if (/^(no|nope|deny|don t|do not|cancel|stop)\b/.test(said) && has('no')) return 'no';
  if (/\balways\b/.test(said) && has('always')) return 'always';
  if (/^(yes|yeah|yep|yup|sure|ok|okay|once|allow|go ahead|do it)\b/.test(said) && has('once')) return 'once';
  // An agent's question: a choice by its label, or "option two".
  const numbers = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
  const n = said.match(/^(?:option |number |choice )?(\d|one|two|three|four|five|six|seven|eight|nine)$/);
  if (n) {
    const token = n[1]!;
    const i = /\d/.test(token) ? Number(token) - 1 : numbers.indexOf(token);
    return options[i]?.id;
  }
  return options.find((o) => o.label.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').trim() === said)?.id;
}

/** Mono samples at any rate → 16 kHz 16-bit WAV, which every Whisper server reads. */
export function encodeWav(samples: Float32Array, rate: number): Blob {
  const target = 16000;
  const ratio = rate / target;
  const length = Math.floor(samples.length / ratio);
  const pcm = new Int16Array(length);
  for (let i = 0; i < length; i++) {
    // Average the source samples that fall in this output sample: a cheap low-pass.
    const from = Math.floor(i * ratio);
    const to = Math.min(samples.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = from; j < to; j++) sum += samples[j]!;
    const v = Math.max(-1, Math.min(1, sum / Math.max(1, to - from)));
    pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  const buffer = new ArrayBuffer(44 + pcm.byteLength);
  const view = new DataView(buffer);
  const text = (offset: number, s: string) => [...s].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + pcm.byteLength, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, target, true);
  view.setUint32(28, target * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, pcm.byteLength, true);
  new Int16Array(buffer, 44).set(pcm);
  return new Blob([buffer], { type: 'audio/wav' });
}
