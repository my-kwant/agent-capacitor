#!/usr/bin/env node
// What a harness starts to reach its agent in a-jit: `ajit-mcp <socket> <agent>`.
// It carries MCP between its own stdin and stdout and a-jit's socket, and knows
// nothing of either. Stdout is MCP's alone: anything to say goes to stderr.

import { connect } from 'node:net';

const [path, agent] = process.argv.slice(2);
if (!path || !agent) {
	console.error('Usage: ajit-mcp <socket> <agent>');
	process.exit(2);
}

/** a-jit may still be starting. */
const TRIES = { count: 20, everyMs: 500 };

function fail(reason) {
	console.error(`ajit-mcp: ${reason}`);
	process.exit(1);
}

function open(triesLeft) {
	const socket = connect(path);
	socket.once('error', (err) => {
		if (triesLeft > 1 && (err.code === 'ENOENT' || err.code === 'ECONNREFUSED')) {
			return void setTimeout(() => open(triesLeft - 1), TRIES.everyMs);
		}
		fail(`a-jit doesn't answer at ${path} (${err.code ?? err.message}). Start it, then restart this harness.`);
	});
	socket.once('connect', () => {
		socket.removeAllListeners('error');
		socket.on('error', (err) => fail(`lost a-jit: ${err.message}`));
		socket.write(`${JSON.stringify({ agent })}\n`);
		answered(socket);
	});
}

/** Reads a-jit's one line of answer, then carries everything else across untouched. */
function answered(socket) {
	let received = Buffer.alloc(0);
	const onData = (chunk) => {
		received = Buffer.concat([received, chunk]);
		const end = received.indexOf('\n');
		if (end < 0) {
			return;
		}
		socket.off('data', onData);
		socket.off('close', onEarlyClose);
		socket.pause();
		let answer;
		try {
			answer = JSON.parse(received.subarray(0, end).toString('utf8'));
		} catch {
			answer = { ok: false, reason: 'a-jit gave an answer that is not JSON.' };
		}
		if (!answer.ok) {
			return fail(answer.reason ?? 'a-jit refused.');
		}
		const rest = received.subarray(end + 1);
		if (rest.length > 0) {
			process.stdout.write(rest);
		}
		socket.pipe(process.stdout);
		process.stdin.pipe(socket);
		socket.on('close', () => process.exit(0));
	};
	const onEarlyClose = () => fail('a-jit closed the connection before answering.');
	socket.on('data', onData);
	socket.on('close', onEarlyClose);
}

open(TRIES.count);
