import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { AnswerBody, DismissBody, InputBody, ViewCallBody, type TranscribeReply } from '@ajit/protocol';
import { buildPage, type PageFile } from '@ajit/web/build';
import { Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE } from 'hono/streaming';
import type { Shell } from './commands.ts';
import type { Terminal } from './terminal.ts';

// The page, its event stream, what it sends back, and speech. Nothing here
// decides anything: lines go to the shell, answers to the terminal.


/** Any Whisper server: whisper.cpp's /inference, or an OpenAI-compatible /v1/audio/transcriptions. */
const STT_URL = process.env.AJIT_STT_URL || 'http://127.0.0.1:8178/inference';
const STT_MODEL = process.env.AJIT_STT_MODEL || 'whisper-1';
const STT_LANGUAGE = process.env.AJIT_STT_LANGUAGE;
/** Extra `host:port` names the page may be served under, e.g. a forwarded port: comma-separated. */
const EXTRA_HOSTS = (process.env.AJIT_ALLOWED_HOSTS || '').split(',').map((h) => h.trim()).filter(Boolean);

/** The content type each POST must carry. None is a "simple" type, so a cross-site page can't send one without a CORS preflight, which this server never answers. */
const POST_TYPES: Record<string, string> = {
	'/input': 'application/json',
	'/answer': 'application/json',
	'/view-call': 'application/json',
	'/transcribe': 'audio/wav',
};

export type Verdict = { kind: 'allowed' } | { kind: 'refused'; status: 403 | 415; reason: string };

type RequestHeaders = { method?: string; url?: string; host?: string; origin?: string; contentType?: string };

/**
 * Whether a request may reach the shell or the terminal. Listening on
 * 127.0.0.1 keeps other machines out, not other web pages: any page the user
 * opens can send requests here. So:
 * - `Host` must name this server, which defeats DNS rebinding (a foreign
 *   name resolved to 127.0.0.1 would otherwise read `/events`).
 * - A POST must come from this server's own page (`Origin`), and carry its
 *   endpoint's content type, so a cross-site form or `no-cors` fetch is refused.
 */
export function checkRequest(request: RequestHeaders, allowedHosts: readonly string[]): Verdict {
	const host = (request.host ?? '').toLowerCase();
	if (!allowedHosts.includes(host)) {
		return { kind: 'refused', status: 403, reason: `Unknown host "${host}".` };
	}
	if (request.method !== 'POST') {
		return { kind: 'allowed' };
	}
	const allowedOrigins = allowedHosts.map((h) => `http://${h}`);
	if (!allowedOrigins.includes((request.origin ?? '').toLowerCase())) {
		return { kind: 'refused', status: 403, reason: `Unknown origin "${request.origin ?? ''}".` };
	}
	const expectedType = POST_TYPES[request.url ?? ''];
	const actualType = (request.contentType ?? '').split(';')[0]!.trim().toLowerCase();
	if (expectedType !== undefined && actualType !== expectedType) {
		return { kind: 'refused', status: 415, reason: `Expected ${expectedType}.` };
	}
	return { kind: 'allowed' };
}

/** The names this server answers to: loopback on the port it is bound to, plus any configured. */
function hostsFor(port: number): string[] {
	return [`127.0.0.1:${port}`, `localhost:${port}`, ...EXTRA_HOSTS.map((h) => h.toLowerCase())];
}

/** Refuses what `checkRequest` refuses, before any route runs. */
function onlyOwnPage(boundPort: () => number): MiddlewareHandler {
	return async (c, next) => {
		const verdict = checkRequest(
			{
				method: c.req.method,
				url: c.req.path,
				host: c.req.header('host'),
				origin: c.req.header('origin'),
				contentType: c.req.header('content-type'),
			},
			hostsFor(boundPort()),
		);
		if (verdict.kind === 'refused') {
			console.warn(`Refused ${c.req.method} ${c.req.path}: ${verdict.reason}`);
			return c.body(null, verdict.status);
		}
		await next();
	};
}

/** The routes. `boundPort` is read per request, since the port is known only once listening. */
export function createApp({ terminal, shell, boundPort }: { terminal: Terminal; shell: Shell; boundPort: () => number }): Hono {
	const app = new Hono();
	app.use(onlyOwnPage(boundPort));


	app.get('/events', (c) =>
		streamSSE(c, async (stream) => {
			const unsubscribe = terminal.subscribe((event) => void stream.writeSSE({ data: JSON.stringify(event) }));
			// Held open until the page goes away.
			await new Promise<void>((resolve) =>
				stream.onAbort(() => {
					unsubscribe();
					resolve();
				}),
			);
		}),
	);

	app.post('/input', bodyLimit({ maxSize: 1_000_000 }), async (c) => {
		const parsed = InputBody.safeParse(await c.req.json().catch(() => undefined));
		if (!parsed.success) {
			return c.body(null, 400);
		}
		const { line, spoken } = parsed.data;
		// Answered at once: what the line does arrives on the event stream.
		(spoken ? shell.spoken(line) : shell.command(line)).catch((err: unknown) => console.error(err));
		return c.body(null, 204);
	});

	app.post('/answer', bodyLimit({ maxSize: 100_000 }), async (c) => {
		const parsed = AnswerBody.safeParse(await c.req.json().catch(() => undefined));
		if (!parsed.success) {
			return c.body(null, 400);
		}
		const { id, answer, spoken } = parsed.data;
		const settled = terminal.answer(id, answer, Boolean(spoken));
		return c.body(null, settled ? 204 : 409);
	});

	app.post('/dismiss', bodyLimit({ maxSize: 1_000_000 }), async (c) => {
		const parsed = DismissBody.safeParse(await c.req.json().catch(() => undefined));
		if (!parsed.success) {
			return c.body(null, 400);
		}
		terminal.dismiss(parsed.data.ids);
		return c.body(null, 204);
	});

	// A view's frame can't reach the network; the page forwards what it posts.
	app.post('/view-call', bodyLimit({ maxSize: 100_000 }), async (c) => {
		const parsed = ViewCallBody.safeParse(await c.req.json().catch(() => undefined));
		if (!parsed.success) {
			return c.body(null, 400);
		}
		return c.body(null, terminal.viewCall(parsed.data) ? 204 : 404);
	});

	app.post('/transcribe', bodyLimit({ maxSize: 10_000_000 }), async (c) => {
		try {
			const text = await transcribe(new Uint8Array(await c.req.arrayBuffer()));
			return c.json({ text } satisfies TranscribeReply);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return c.json({ error: `No speech server at ${STT_URL} (${message}). Set AJIT_STT_URL.` } satisfies TranscribeReply, 502);
		}
	});

	// The page's own files, bundled once on the first request. Only what the
	// build produced is served: nothing is read from disk by request path.
	let page: Promise<ReadonlyMap<string, PageFile>> | undefined;
	app.get('*', async (c) => {
		// A failed build is tried again on the next request.
		page ??= buildPage().catch((err: unknown) => {
			page = undefined;
			throw err;
		});
		const file = (await page).get(c.req.path);
		if (!file) {
			return c.notFound();
		}
		return c.body(file.body, 200, { 'Content-Type': file.type });
	});

	app.onError((err, c) => {
		console.error(err);
		return c.body(null, 500);
	});

	return app;
}

export function startHttp({ terminal, shell, port }: { terminal: Terminal; shell: Shell; port: number }): Server {
	let server: Server | undefined;
	const boundPort = () => (server!.address() as AddressInfo).port;
	const app = createApp({ terminal, shell, boundPort });
	// Said only once the port is bound; a port in use fails the start instead.
	server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, (info) => console.log(`a-jit on http://127.0.0.1:${info.port}`)) as Server;
	return server;
}

/** Sends recorded speech to the Whisper server. Audio goes nowhere else. */
async function transcribe(audio: Uint8Array<ArrayBuffer>): Promise<string> {
	const form = new FormData();
	form.append('file', new Blob([audio], { type: 'audio/wav' }), 'speech.wav');
	form.append('model', STT_MODEL);
	form.append('response_format', 'json');
	form.append('temperature', '0');
	if (STT_LANGUAGE) {
		form.append('language', STT_LANGUAGE);
	}
	const reply = await fetch(STT_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(30_000) });
	if (!reply.ok) {
		const replyText = await reply.text();
		throw new Error(`${reply.status} ${replyText.slice(0, 200)}`);
	}
	const { text = '' } = (await reply.json()) as { text?: string };
	return text.replace(/\s*\n\s*/g, ' ').trim();
}
