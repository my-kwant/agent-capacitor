import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { join } from 'node:path';
import type { AnswerBody, InputBody, TranscribeReply } from '@ajit/protocol';
import type { Shell } from './commands.ts';
import type { Terminal } from './terminal.ts';

// The page, its event stream, what it sends back, and speech. Nothing here
// decides anything: lines go to the shell, answers to the terminal.

const PAGE = join(import.meta.dirname, 'page.html');
const VOICE = join(import.meta.dirname, 'voice.js');

/** Any Whisper server: whisper.cpp's /inference, or an OpenAI-compatible /v1/audio/transcriptions. */
const STT_URL = process.env.AJIT_STT_URL || 'http://127.0.0.1:8178/inference';
const STT_MODEL = process.env.AJIT_STT_MODEL || 'whisper-1';
const STT_LANGUAGE = process.env.AJIT_STT_LANGUAGE;

export function startHttp({ terminal, shell, port }: { terminal: Terminal; shell: Shell; port: number }): Server {
  const server = createServer(async (req, res) => {
    const sendJson = (status: number, value: TranscribeReply) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    try {
      if (req.method === 'GET' && req.url === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(await readFile(PAGE));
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
  server.listen(port, '127.0.0.1', () => console.log(`a-jit on http://127.0.0.1:${port}`));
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
