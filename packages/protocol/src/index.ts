import * as z from 'zod/mini';

// What the page and the server say to each other, as zod schemas: each side
// parses what it receives instead of trusting a cast, and the types come from
// the schemas. zod/mini, so the page bundles only the parts it uses.
//
//   GET  /events      server-sent events, each one PageEvent as JSON
//   POST /input       InputBody → 204
//   POST /answer      AnswerBody → 204, or 409 if the prompt is gone or refuses a spoken answer
//   POST /transcribe  WAV bytes → TranscribeReply

/** One answer a prompt offers. */
export const Option = z.object({ id: z.string(), label: z.string() });
export type Option = z.infer<typeof Option>;

export const PageEvent = z.discriminatedUnion('kind', [
  /** A line in the log, from "user", "system" or an agent. */
  z.object({ kind: z.literal('line'), who: z.string(), text: z.string() }),
  /** A quieter line: what an agent is doing, with optional detail to expand. */
  z.object({ kind: z.literal('note'), who: z.string(), text: z.string(), detail: z.optional(z.string()) }),
  z.object({ kind: z.literal('busy'), who: z.string(), busy: z.boolean() }),
  /** Output shown in the JSON view. `collapsed` when an agent also read it. */
  z.object({ kind: z.literal('json'), id: z.string(), title: z.string(), value: z.unknown(), collapsed: z.optional(z.boolean()) }),
  /** A live view: `html` is a sandboxed srcdoc; its values follow as view-value. */
  z.object({ kind: z.literal('view'), id: z.string(), who: z.string(), title: z.string(), html: z.string() }),
  z.object({ kind: z.literal('view-value'), id: z.string(), value: z.unknown() }),
  z.object({ kind: z.literal('view-status'), id: z.string(), status: z.enum(['done', 'error']), error: z.optional(z.string()) }),
  /**
   * A question for the user. `from` is "system" for the runtime's own prompts,
   * which only it can raise, or the asking agent's name. `voice`: whether a
   * spoken answer may settle it.
   */
  z.object({
    kind: z.literal('prompt'),
    id: z.string(),
    from: z.string(),
    text: z.string(),
    detail: z.optional(z.string()),
    options: z.array(Option),
    voice: z.boolean(),
  }),
  z.object({ kind: z.literal('prompt-done'), id: z.string(), answer: z.string() }),
]);
export type PageEvent = z.infer<typeof PageEvent>;

/** A line the user typed or said. Spoken lines are always messages, never commands. */
export const InputBody = z.object({ line: z.string().check(z.maxLength(10_000)), spoken: z.optional(z.boolean()) });
export type InputBody = z.infer<typeof InputBody>;

/** `answer` is the id of one of the prompt's options. */
export const AnswerBody = z.object({ id: z.string(), answer: z.string(), spoken: z.optional(z.boolean()) });
export type AnswerBody = z.infer<typeof AnswerBody>;

export const TranscribeReply = z.union([z.object({ text: z.string() }), z.object({ error: z.string() })]);
export type TranscribeReply = z.infer<typeof TranscribeReply>;
