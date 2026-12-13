import type { MicVAD } from '@ricky0123/vad-web';
import { transcribe } from '../api.ts';
import { RULES, createPauses, encodeWav, isPhantom, isSpeech } from './rules.ts';

// Listening. While the microphone is on, Silero VAD says how likely each
// 32 ms frame is to be speech, and the frame goes through the pause rules: a
// short pause transcribes what was said so far and shows it on the command
// line, a longer one sends it. Any other key or a click during an utterance
// holds it: the words stay on the command line for editing, and Enter sends
// them as typed. Silero is loaded only when the microphone is turned on.

/** Silero hands over 16 kHz mono frames. */
const SAMPLE_RATE = 16000;
/** Where the server serves Silero's model, its audio worklet and the ONNX runtime. */
const VAD_ASSETS = '/vad/';

type Listening = { kind: 'off' } | { kind: 'starting' } | { kind: 'on'; vad: MicVAD };

/** What the microphone asks of the page. */
export type MicrophoneHost = {
  /** The voice part of the status line; '' clears it. */
  note(text: string): void;
  /** Words heard so far, shown on the command line as not yet sent. */
  showHeard(text: string): void;
  /** The command line's words stay, but as the user's own. */
  keepHeard(): void;
  clearCommand(): void;
  commandText(): string;
  /** Whether speech is going on right now, and whether the microphone is on. */
  changed(state: { on: boolean; hearing: boolean }): void;
  /** A finished utterance: an answer to the open prompt, or a message. */
  deliver(text: string): void;
  /** Something the user should see in the log. */
  report(text: string): void;
};

export class Microphone {
  private readonly pauses = createPauses();
  private listening: Listening = { kind: 'off' };
  /** Recent audio from before speech began, so the first syllable isn't cut. */
  private ring: Float32Array[] = [];
  private utterance: Float32Array[] = [];
  /** Bumped by each transcription, so only the newest one shows. */
  private version = 0;
  private heard = '';
  private holding = false;
  private currentNote = '';

  constructor(private readonly host: MicrophoneHost) {}

  get on(): boolean {
    return this.listening.kind === 'on';
  }

  /** Whether an utterance is under way or held, which Escape drops. */
  get active(): boolean {
    return this.holding || this.pauses.speaking;
  }

  toggle(): void {
    switch (this.listening.kind) {
      case 'off':
        void this.start();
        return;
      case 'on':
        this.stop();
        return;
      case 'starting':
        // Silero is still loading; the toggle that started it stands.
        return;
    }
  }

  async start(): Promise<void> {
    this.listening = { kind: 'starting' };
    this.note('🎙 starting…');
    let vad: MicVAD;
    try {
      // A CommonJS package: imported from an ES module, its exports arrive as `default`.
      const { MicVAD } = (await import('@ricky0123/vad-web')).default;
      vad = await MicVAD.new({
        model: 'v5',
        baseAssetPath: VAD_ASSETS,
        onnxWASMBasePath: VAD_ASSETS,
        startOnLoad: false,
        onFrameProcessed: (probabilities, frame) => this.onFrame(probabilities.isSpeech, frame),
      });
      await vad.start();
    } catch (err) {
      this.listening = { kind: 'off' };
      this.note('');
      this.host.report(`🎙 No microphone: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    this.listening = { kind: 'on', vad };
    this.changed();
    const hint = '🎙 on · pause to send · Ctrl+Space to stop';
    this.note(hint);
    setTimeout(() => {
      if (this.currentNote === hint) {
        this.note('');
      }
    }, 3000);
  }

  stop(): void {
    if (this.listening.kind === 'on') {
      void this.listening.vad.destroy();
    }
    this.listening = { kind: 'off' };
    this.pauses.reset();
    this.utterance = [];
    this.ring = [];
    this.holding = false;
    this.changed();
    this.host.keepHeard();
    this.note('');
  }

  /** A key or a click during an utterance: keep the words for editing, stop listening to this one. */
  hold(): void {
    if (!this.pauses.speaking || this.holding) {
      return;
    }
    this.holding = true;
    this.pauses.reset();
    this.utterance = [];
    this.version++;
    this.host.keepHeard();
    this.note('🎙 held · edit and press Enter, or Esc to drop');
  }

  /** The user sent or dropped the command line: listen afresh. */
  release(): void {
    if (!this.holding && !this.pauses.speaking) {
      return;
    }
    this.holding = false;
    this.pauses.reset();
    this.utterance = [];
    this.heard = '';
    this.host.keepHeard();
    this.note('');
  }

  private onFrame(probability: number, frame: Float32Array): void {
    if (this.holding || this.listening.kind !== 'on') {
      // Held: the user is editing what was heard; listen again after Enter or Esc.
      return;
    }
    const ms = (frame.length / SAMPLE_RATE) * 1000;
    const copy = new Float32Array(frame);
    const wasSpeaking = this.pauses.speaking;
    const step = this.pauses.feed(isSpeech(probability, wasSpeaking), ms);
    if (this.pauses.speaking !== wasSpeaking) {
      this.changed();
    }
    switch (step.action) {
      case 'idle':
        this.ring.push(copy);
        while (this.ring.length * ms > RULES.preRoll) {
          this.ring.shift();
        }
        return;
      case 'start':
        this.utterance = [...this.ring, copy];
        this.ring = [];
        this.heard = '';
        this.note('🎙 listening…');
        return;
      case 'drop':
        this.utterance = [];
        this.note('');
        return;
      case 'phrase':
        this.utterance.push(copy);
        void this.transcribe([...this.utterance]).then((text) => {
          if (text !== undefined && !this.holding && this.pauses.speaking) {
            this.host.showHeard(text);
          }
        });
        return;
      case 'countdown':
        this.utterance.push(copy);
        this.note(`🎙 sending in ${(step.remaining / 1000).toFixed(1)}s · any key holds it`);
        if (this.heard && !this.host.commandText()) {
          this.host.showHeard(this.heard);
        }
        return;
      case 'send':
        this.utterance.push(copy);
        void this.finish();
        return;
      case 'speaking':
        this.utterance.push(copy);
        return;
    }
  }

  private async finish(): Promise<void> {
    // Take this utterance's audio now: the next one may start while it's transcribed.
    const chunks = this.utterance;
    const before = this.heard;
    this.utterance = [];
    this.heard = '';
    const text = (await this.transcribe(chunks)) ?? before;
    this.host.clearCommand();
    this.note('');
    if (!chunks.length || isPhantom(text)) {
      return;
    }
    this.host.deliver(text);
  }

  /** The words in these chunks, or undefined if the server failed or a newer transcription is coming. */
  private async transcribe(chunks: Float32Array[]): Promise<string | undefined> {
    const mine = ++this.version;
    const reply = await transcribe(encodeWav(joined(chunks), SAMPLE_RATE));
    if ('error' in reply) {
      this.note(`🎙 ${reply.error}`);
      return undefined;
    }
    if (mine !== this.version) {
      return undefined;
    }
    this.heard = reply.text;
    this.pauses.setText(this.heard);
    return this.heard;
  }

  private note(text: string): void {
    this.currentNote = text;
    this.host.note(text);
  }

  private changed(): void {
    this.host.changed({ on: this.on, hearing: this.pauses.speaking });
  }
}

function joined(chunks: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(chunks.reduce((n, chunk) => n + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}
