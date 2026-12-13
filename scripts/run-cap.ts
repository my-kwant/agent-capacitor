/**
 * Runs one capability through the same `invoke` the runtime uses: input is
 * parsed before `run`, every value after it.
 *
 *   npm run cap -- brave/web-search          with brave/web-search.mock.ts
 *   npm run cap -- host/telemetry 8000       stop after 8 s (default 10 s)
 *
 * The input comes from a companion `<name>.mock.ts`, if there is one: its
 * default export is the input, or a function that returns it. The capability
 * knows nothing of it, and the registry skips it (it isn't a capability name).
 */
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { invoke, type Invokable } from '@ajit/core';

const [name, limit = '10000'] = process.argv.slice(2);
if (!name || !/^[a-z][\w-]*[./][a-z][\w-]*$/.test(name)) {
  console.error('usage: npm run cap -- <group>/<name> [ms]');
  process.exit(1);
}

if (existsSync('.env')) {
  loadEnvFile();
}

const file = `${join(resolve('caps'), ...name.split(/[./]/))}.ts`;
if (!existsSync(file)) {
  console.error(`${name}: no ${file}`);
  process.exit(1);
}
const cap = (await import(pathToFileURL(file).href)).default as Invokable;

const mockFile = file.replace(/\.ts$/, '.mock.ts');
let mock: unknown;
if (existsSync(mockFile)) {
  mock = (await import(pathToFileURL(mockFile).href)).default;
}
let input: unknown = mock;
if (typeof mock === 'function') {
  input = await mock();
}
if (cap.input && input === undefined) {
  console.warn(`${name} takes input and has no ${mockFile}; trying it with none.`);
}
console.info(`${name} (${cap.type}) with`, input ?? '(no input)');

const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), Number(limit));
const started = Date.now();
let count = 0;
try {
  for await (const value of invoke(cap, input, controller.signal)) {
    count += 1;
    const elapsedSeconds = ((Date.now() - started) / 1000).toFixed(1);
    console.log(`[${elapsedSeconds} s]`, JSON.stringify(value, null, 2));
  }
} catch (error) {
  if (!controller.signal.aborted) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
} finally {
  clearTimeout(timer);
}
if (controller.signal.aborted) {
  console.info(`stopped after ${limit} ms, ${count} value(s)`);
} else {
  console.info(`done, ${count} value(s)`);
}
