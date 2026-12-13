import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { AnswerBody, InputBody, TranscribeReply } from '@ajit/protocol';
import type { Shell } from './commands.ts';
import type { Terminal } from './terminal.ts';

// The page, its event stream, what it sends back, and speech. Nothing here
// decides anything: lines go to the shell, answers to the terminal.
//
// Only the page this server served may talk to it. Without these checks any
// web page the user visits could post commands (`policy <agent> mutating
// allow`) and answer open prompts, and a DNS-rebound name could read /events:
//   - Host must be 127.0.0.1:<port> or localhost:<port>, so a rebound name
//     (evil.example → 127.0.0.1) can't read the page, its token or /events.
//   - Origin, when the browser sends one, must be this server's.
//   - Everything but the page and voice.js needs the token: a random value
//     made at each start and written into the page. POSTs send it as a
//     header; /events takes it as ?token=, since EventSource can't set headers.
//   - /input and /answer take only application/json and /transcribe only
//     audio/wav, so a cross-site form or a text/plain fetch can't reach them.

const PAGE = join(import.meta.dirname, 'page.html');
const VOICE = join(import.meta.dirname, 'voice.js');

/** Any Whisper server: whisper.cpp's /inference, or an OpenAI-compatible /v1/audio/transcriptions. */
const STT_URL = process.env.AJIT_STT_URL || 'http://127.0.0.1:8178/inference';
const STT_MODEL = process.env.AJIT_STT_MODEL || 'whisper-1';
const STT_LANGUAGE = process.env.AJIT_STT_LANGUAGE;

/** The header a POST carries the token in. */
export const TOKEN_HEADER = 'x-ajit-token';

/** Where page.html takes the token; the server writes it in when it serves the page. */
const TOKEN_PLACEHOLDER = '__AJIT_TOKEN__';

/** A fresh token for one start of the server. */
export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

type HttpSettings = {
  terminal: Terminal;
  shell: Shell;
  port: number;
  /** Made fresh when not given; tests pass their own. */
  token?: string;
};

export function startHttp({ terminal, shell, port, token = newToken() }: HttpSettings): Server {
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const allowedOrigins = new Set([...allowedHosts].map((host) => `http://${host}`));

  const server = createServer(async (req, res) => {
    const sendJson = (status: number, value: TranscribeReply) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    try {
      const host = req.headers.host ?? '';
      if (!allowedHosts.has(host)) {
        return refuse(res, 403, 'Unknown host.');
      }
      const origin = req.headers.origin;
      if (origin !== undefined && !allowedOrigins.has(origin)) {
        return refuse(res, 403, 'Unknown origin.');
      }
      const url = new URL(req.url ?? '/', `http://${host}`);
      const path = url.pathname;

      if (req.method === 'GET' && path === '/') {
        const page = (await readFile(PAGE, 'utf8')).replaceAll(TOKEN_PLACEHOLDER, token);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          // The page holds the token: don't cache it, and don't let another site frame it.
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "frame-ancestors 'none'",
          'X-Frame-Options': 'DENY',
          'Referrer-Policy': 'no-referrer',
        });
        return res.end(page);
      }
      if (req.method === 'GET' && path === '/voice.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
        return res.end(await readFile(VOICE));
      }

      if (!sameToken(presentedToken(req, url), token)) {
        return refuse(res, 401, 'Missing or wrong token. Reload the page.');
      }

      if (req.method === 'GET' && path === '/events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        const unsubscribe = terminal.subscribe((event) => res.write(`data: ${JSON.stringify(event)}\n\n`));
        req.on('close', unsubscribe);
        return;
      }
      if (req.method === 'POST' && path === '/input') {
        if (!hasType(req, 'application/json')) {
          return refuse(res, 415, 'Send application/json.');
        }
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
      if (req.method === 'POST' && path === '/answer') {
        if (!hasType(req, 'application/json')) {
          return refuse(res, 415, 'Send application/json.');
        }
        const { id, answer, spoken } = JSON.parse(await body(req)) as AnswerBody;
        const settled = terminal.answer(String(id), String(answer), Boolean(spoken));
        const status = settled ? 204 : 409;
        return res.writeHead(status).end();
      }
      if (req.method === 'POST' && path === '/transcribe') {
        if (!hasType(req, 'audio/wav')) {
          return refuse(res, 415, 'Send audio/wav.');
        }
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
  server.listen(port, '127.0.0.1', () => console.log(`a-jit on http://127.0.0.1:${port}`));
  return server;
}

function refuse(res: ServerResponse, status: number, reason: string) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(reason);
}

/** The token a request carries: the header, or for a GET (EventSource), ?token=. */
function presentedToken(req: IncomingMessage, url: URL): string {
  const header = req.headers[TOKEN_HEADER];
  if (typeof header === 'string') {
    return header;
  }
  if (req.method === 'GET') {
    return url.searchParams.get('token') ?? '';
  }
  return '';
}

function sameToken(given: string, expected: string): boolean {
  const givenBytes = Buffer.from(given);
  const expectedBytes = Buffer.from(expected);
  return givenBytes.length === expectedBytes.length && timingSafeEqual(givenBytes, expectedBytes);
}

/** Whether the body's declared type is `type`, ignoring parameters such as charset. */
function hasType(req: IncomingMessage, type: string): boolean {
  const declared = req.headers['content-type'] ?? '';
  return declared.split(';')[0]!.trim().toLowerCase() === type;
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
