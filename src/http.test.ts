import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import type { Shell } from './commands.ts';
import { startHttp, TOKEN_HEADER } from './http.ts';
import type { Terminal } from './terminal.ts';

const TOKEN = 'test-token-0123456789';

describe('http: only the page this server served may talk to it', () => {
  const commands: string[] = [];
  const answers: string[] = [];
  const terminal = {
    subscribe: () => () => {},
    answer: (id: string, answer: string) => {
      answers.push(`${id}=${answer}`);
      return true;
    },
  } as unknown as Terminal;
  const shell = {
    command: async (line: string) => {
      commands.push(line);
    },
    spoken: async (line: string) => {
      commands.push(line);
    },
  } as unknown as Shell;

  let base = '';
  let port = 0;
  let close = () => {};

  before(async () => {
    // The allowed Host names the port, so find a free one first.
    const { createServer } = await import('node:net');
    const probe = createServer().listen(0, '127.0.0.1');
    await new Promise((resolve) => probe.once('listening', resolve));
    port = (probe.address() as AddressInfo).port;
    await new Promise((resolve) => probe.close(resolve));

    const server = startHttp({ terminal, shell, port, token: TOKEN });
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${port}`;
    close = () => server.close();
  });
  after(() => close());

  const json = { 'Content-Type': 'application/json' };

  test('the page carries the token and refuses to be framed', async () => {
    const reply = await fetch(`${base}/`);
    assert.equal(reply.status, 200);
    assert.match(await reply.text(), new RegExp(`content="${TOKEN}"`));
    assert.equal(reply.headers.get('x-frame-options'), 'DENY');
  });

  test('a POST without the token is refused and runs nothing', async () => {
    const reply = await fetch(`${base}/input`, { method: 'POST', headers: json, body: JSON.stringify({ line: 'policy a mutating allow' }) });
    assert.equal(reply.status, 401);
    assert.deepEqual(commands, []);
  });

  test('text/plain, the type a cross-site fetch can send without asking, is refused', async () => {
    const reply = await fetch(`${base}/input`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', [TOKEN_HEADER]: TOKEN },
      body: JSON.stringify({ line: 'help' }),
    });
    assert.equal(reply.status, 415);
    assert.deepEqual(commands, []);
  });

  test('another origin is refused even with the token', async () => {
    const reply = await fetch(`${base}/answer`, {
      method: 'POST',
      headers: { ...json, [TOKEN_HEADER]: TOKEN, Origin: 'https://evil.example' },
      body: JSON.stringify({ id: 'p-x', answer: 'yes' }),
    });
    assert.equal(reply.status, 403);
    assert.deepEqual(answers, []);
  });

  test('a rebound host name is refused, page included', async () => {
    // fetch won't set Host, so speak HTTP directly.
    const { request } = await import('node:http');
    const status = await new Promise<number>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: '/', headers: { Host: `evil.example:${port}` } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(status, 403);
  });

  test('/events needs the token', async () => {
    const reply = await fetch(`${base}/events`);
    assert.equal(reply.status, 401);
  });

  test('the page itself gets through: token, JSON and its own origin', async () => {
    const reply = await fetch(`${base}/input`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8', [TOKEN_HEADER]: TOKEN, Origin: base },
      body: JSON.stringify({ line: 'help' }),
    });
    assert.equal(reply.status, 204);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(commands, ['help']);
  });
});
