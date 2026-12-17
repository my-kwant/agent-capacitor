import * as z from 'zod/mini';

// What the page and the server say to each other, as zod schemas: each side
// parses what it receives instead of trusting a cast, and the types come from
// the schemas. zod/mini, so the page bundles only the parts it uses.
//
//   GET  /events      server-sent events, each one PageEvent as JSON
//   POST /input       InputBody → 204
//   POST /answer      AnswerBody → 204, or 409 if the prompt is gone or refuses a spoken answer
//   POST /dismiss     DismissBody → 204
//   POST /view-call   ViewCallBody → 204, or 404 if there is no such view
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
	/** What a view's own call gave: `call` is the number the view opened it with. A call ends, or fails, once. */
	z.object({ kind: z.literal('view-call-value'), id: z.string(), call: z.number(), value: z.unknown() }),
	z.object({ kind: z.literal('view-call-end'), id: z.string(), call: z.number() }),
	z.object({ kind: z.literal('view-call-error'), id: z.string(), call: z.number(), error: z.string() }),
	/**
	 * A question for the user. `from` is "system" for the gate's own prompts,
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
	/**
	 * Shown beside the log. A repeat has the same id and replaces it. `from` is
	 * the agent that sent it, `at` is in milliseconds, and `times` counts repeats.
	 */
	z.object({
		kind: z.literal('notification'),
		id: z.string(),
		from: z.string(),
		title: z.string(),
		body: z.optional(z.string()),
		at: z.number(),
		times: z.number(),
	}),
	z.object({ kind: z.literal('notifications-gone'), ids: z.array(z.string()) }),
	/**
	 * A question from the runtime that came up while nobody may be there. It is
	 * shown beside the log and takes a click, never a key or speech. `at` and
	 * `until` are in milliseconds: when it was asked, and when it counts as a no.
	 */
	z.object({
		kind: z.literal('question'),
		id: z.string(),
		text: z.string(),
		detail: z.optional(z.string()),
		options: z.array(Option),
		at: z.number(),
		until: z.number(),
	}),
	z.object({ kind: z.literal('question-gone'), id: z.string() }),
]);
export type PageEvent = z.infer<typeof PageEvent>;

/** A line the user typed or said. Spoken lines are always messages, never commands. */
export const InputBody = z.object({ line: z.string().check(z.maxLength(10_000)), spoken: z.optional(z.boolean()) });
export type InputBody = z.infer<typeof InputBody>;

/** `answer` is the id of one of the prompt's options. */
export const AnswerBody = z.object({ id: z.string(), answer: z.string(), spoken: z.optional(z.boolean()) });
export type AnswerBody = z.infer<typeof AnswerBody>;

/** Notifications the user is done with. One that is already gone is ignored. */
export const DismissBody = z.object({ ids: z.array(z.string()).check(z.maxLength(1_000)) });
export type DismissBody = z.infer<typeof DismissBody>;

/**
 * A view calls a capability, or closes a call it opened. `view` is the
 * view's id, `call` the number the view gave the call, `name` the capability
 * as "caps/<group>/<name>".
 */
export const ViewCallBody = z.discriminatedUnion('action', [
	z.object({ action: z.literal('open'), view: z.string(), call: z.number(), name: z.string().check(z.maxLength(200)), input: z.optional(z.unknown()) }),
	z.object({ action: z.literal('close'), view: z.string(), call: z.number() }),
]);
export type ViewCallBody = z.infer<typeof ViewCallBody>;

export const TranscribeReply = z.union([z.object({ text: z.string() }), z.object({ error: z.string() })]);
export type TranscribeReply = z.infer<typeof TranscribeReply>;
