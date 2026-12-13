import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { AnswerBody, InputBody, TranscribeReply } from '@ajit/protocol';
import type { Shell } from './commands.ts';
import type { Terminal } from './terminal.ts';

// The page, its event stream, what it sends back, and speech. Nothing here
// decides anything: lines go to the shell, answers to the terminal.

const WEB = join(import.meta.dirname, '..', '..', 'web', 'src');
const PAGE = join(WEB, 'page.html');
const VOICE = join(WEB, 'voice.js');
const MARKDOWN = join(WEB, 'markdown.js');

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

export function startHttp({ terminal, shell, port }: { terminal: Terminal; shell: Shell; port: number }): Server {
  const server = createServer(async (req, res) => {
    const sendJson = (status: number, value: TranscribeReply) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    const boundPort = (server.address() as AddressInfo).port;
    const verdict = checkRequest(
      { method: req.method, url: req.url, host: req.headers.host, origin: req.headers.origin, contentType: req.headers['content-type'] },
      hostsFor(boundPort),
    );
    if (verdict.kind === 'refused') {
      console.warn(`Refused ${req.method} ${req.url}: ${verdict.reason}`);
      return res.writeHead(verdict.status).end();
    }
    try {
      if (req.method === 'GET' && req.url === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(await readFile(PAGE));
      }
      if (req.method === 'GET' && req.url === '/markdown.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
        return res.end(await readFile(MARKDOWN));
      }
      if (req.method === 'GET' && req.url === '/voice.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
        return res.end(await readFile(VOICE));
      }
      if (req.method === 'GET' && req.url === '/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        const unsubscribe = terminal.subscribe((event) => res.write(`data: ${JSON.stringify(event)}\n\n`));
        req.on('close', unsubscribe);
        return;
      }
      if (req.method === 'POST' && req.url === '/input') {
        const { line, spoken } = JSON.parse(await body(req)) as InputBody;
        res.writeHead(204).end();
        const text = String(line ?? '');
        if (spoken) {
          await shell.spoken(text);
        } else {
          await shell.command(text);
        }
        return;
      }
      if (req.method === 'POST' && req.url === '/answer') {
        const { id, answer, spoken } = JSON.parse(await body(req)) as AnswerBody;
        const settled = terminal.answer(String(id), String(answer), Boolean(spoken));
        const status = settled ? 204 : 409;
        return res.writeHead(status).end();
      }
      if (req.method === 'POST' && req.url === '/transcribe') {
        try {
          const audio = await bytes(req, 10_000_000);
          const text = await transcribe(audio);
          return sendJson(200, { text });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return sendJson(502, { error: `No speech server at ${STT_URL} (${message}). Set AJIT_STT_URL.` });
        }
      }
      res.writeHead(404).end();
    } catch (err) {
      console.error(err);
      if (!res.headersSent) {
        res.writeHead(500).end();
      }
    }
  });
  // Said only once the port is bound; a port in use fails the start instead.
  server.listen(port, '127.0.0.1', () => console.log(`a-jit on http://127.0.0.1:${(server.address() as AddressInfo).port}`));
  return server;
}

/** Sends recorded speech to the Whisper server. Audio goes nowhere else. */
async function transcribe(audio: Buffer): Promise<string> {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(audio)], { type: 'audio/wav' }), 'speech.wav');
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

async function bytes(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) {
      throw new Error('Too large.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function body(req: IncomingMessage): Promise<string> {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 1_000_000) {
      throw new Error('Too large.');
    }
  }
  return text;
}
