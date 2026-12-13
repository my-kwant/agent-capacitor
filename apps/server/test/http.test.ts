import assert from 'node:assert/strict';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import type { Shell } from '../src/commands.ts';
import { checkRequest, startHttp } from '../src/http.ts';
import { Terminal } from '../src/terminal.ts';

const HOSTS = ['127.0.0.1:4321', 'localhost:4321'];

describe('checkRequest', () => {
  test('the page itself is allowed', () => {
    const verdict = checkRequest(
      { method: 'POST', url: '/input', host: '127.0.0.1:4321', origin: 'http://127.0.0.1:4321', contentType: 'application/json' },
      HOSTS,
    );
    assert.deepEqual(verdict, { kind: 'allowed' });
  });

  test('a foreign host is refused, so DNS rebinding cannot read the event stream', () => {
    const verdict = checkRequest({ method: 'GET', url: '/events', host: 'attacker.example:4321' }, HOSTS);
    assert.equal(verdict.kind === 'refused' && verdict.status, 403);
  });

  test('a POST from another page is refused', () => {
    const verdict = checkRequest(
      { method: 'POST', url: '/answer', host: '127.0.0.1:4321', origin: 'https://attacker.example', contentType: 'application/json' },
      HOSTS,
    );
    assert.equal(verdict.kind === 'refused' && verdict.status, 403);
  });

  test('a POST with no origin is refused', () => {
    const verdict = checkRequest({ method: 'POST', url: '/answer', host: '127.0.0.1:4321', contentType: 'application/json' }, HOSTS);
    assert.equal(verdict.kind === 'refused' && verdict.status, 403);
  });

  test('a simple content type is refused, since a cross-site page can send one without a preflight', () => {
    const verdict = checkRequest(
      { method: 'POST', url: '/input', host: 'localhost:4321', origin: 'http://localhost:4321', contentType: 'text/plain;charset=UTF-8' },
      HOSTS,
    );
    assert.equal(verdict.kind === 'refused' && verdict.status, 415);
  });

  test('speech must be sent as audio/wav', () => {
    const base = { method: 'POST', url: '/transcribe', host: 'localhost:4321', origin: 'http://localhost:4321' };
    assert.equal(checkRequest({ ...base, contentType: 'application/octet-stream' }, HOSTS).kind, 'refused');
    assert.equal(checkRequest({ ...base, contentType: 'audio/wav' }, HOSTS).kind, 'allowed');
  });
});

describe('startHttp', () => {
  const commands: string[] = [];
  const shell = {
    command: async (line: string) => void commands.push(line),
    spoken: async (line: string) => void commands.push(line),
  } as unknown as Shell;
  const terminal = new Terminal();
  const server = startHttp({ terminal, shell, port: 0 });
  let port = 0;

  before(async () => {
    if (!server.listening) {
      await new Promise((resolve) => server.once('listening', resolve));
    }
    port = (server.address() as AddressInfo).port;
  });
  after(() => {
    server.closeAllConnections();
    server.close();
  });

  /** Sends a request with exactly these headers; a browser would add Origin itself. */
  const send = (headers: Record<string, string>, body: string) =>
    new Promise<number>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, method: 'POST', path: '/input', headers }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
      req.end(body);
    });

  test('a cross-site command never reaches the shell', async () => {
    const status = await send(
      { Host: `127.0.0.1:${port}`, Origin: 'https://attacker.example', 'Content-Type': 'text/plain' },
      JSON.stringify({ line: 'create agent evil host' }),
    );
    assert.equal(status, 403);
    assert.deepEqual(commands, []);
  });

  test('the page\'s own command does', async () => {
    const status = await send(
      { Host: `localhost:${port}`, Origin: `http://localhost:${port}`, 'Content-Type': 'application/json' },
      JSON.stringify({ line: 'ls' }),
    );
    assert.equal(status, 204);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(commands, ['ls']);
  });

  test('a body that isn\'t an InputBody is refused before the shell', async () => {
    const status = await send(
      { Host: `localhost:${port}`, Origin: `http://localhost:${port}`, 'Content-Type': 'application/json' },
      JSON.stringify({ text: 'ls' }),
    );
    assert.equal(status, 400);
    assert.deepEqual(commands, ['ls']);
  });

  test('the event stream carries what the terminal says', async () => {
    const received = await new Promise<string>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, method: 'GET', path: '/events', headers: { Host: `127.0.0.1:${port}` } }, (res) => {
        let text = '';
        res.on('data', (chunk) => {
          text += chunk;
          if (text.includes('hello from the test')) {
            req.destroy();
            resolve(text);
          }
        });
        terminal.say('system', 'hello from the test');
      });
      req.on('error', reject);
      req.end();
    });
    assert.match(received, /^data: \{"kind":"line","who":"system","text":"hello from the test"\}/m);
  });
});
