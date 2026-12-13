// What the page and the server say to each other. Types only, so the page can
// import them without pulling in Node.
//
//   GET  /events      server-sent events, each one PageEvent as JSON
//   POST /input       InputBody → 204
//   POST /answer      AnswerBody → 204, or 409 if the prompt is gone or refuses a spoken answer
//   POST /transcribe  WAV bytes (audio/wav) → TranscribeReply
//
// Every request but the page and voice.js carries the token the server wrote
// into the page: POSTs as the X-Ajit-Token header, /events as ?token=. The
// server also refuses an unknown Host or Origin, and a POST /input or
// /answer that isn't application/json.

/** One answer a prompt offers. */
export type Option = { id: string; label: string };

export type PageEvent =
  /** A line in the log, from "user", "system" or an agent. */
  | { kind: 'line'; who: string; text: string }
  /** A quieter line: what an agent is doing, with optional detail to expand. */
  | { kind: 'note'; who: string; text: string; detail?: string }
  | { kind: 'busy'; who: string; busy: boolean }
  /** Output shown in the JSON view. `collapsed` when an agent also read it. */
  | { kind: 'json'; id: string; title: string; value: unknown; collapsed?: boolean }
  /** A live view: `html` is a sandboxed srcdoc; its values follow as view-value. */
  | { kind: 'view'; id: string; who: string; title: string; html: string }
  | { kind: 'view-value'; id: string; value: unknown }
  | { kind: 'view-status'; id: string; status: 'done' | 'error'; error?: string }
  /**
   * A question for the user. `from` is "system" for the runtime's own prompts,
   * which only it can raise, or the asking agent's name. `voice`: whether a
   * spoken answer may settle it.
   */
  | { kind: 'prompt'; id: string; from: 'system' | string; text: string; detail?: string; options: Option[]; voice: boolean }
  | { kind: 'prompt-done'; id: string; answer: string };

/** A line the user typed or said. Spoken lines are always messages, never commands. */
export type InputBody = { line: string; spoken?: boolean };

/** `answer` is the id of one of the prompt's options. */
export type AnswerBody = { id: string; answer: string; spoken?: boolean };

export type TranscribeReply = { text: string } | { error: string };
