import { runInSandbox } from './sandbox/quickjs.ts';

const LIMIT_MS = 5_000;

/** Gives `value` to a program that may call nothing, and returns the first value it gives. `log`: its console. */
export async function transformInSandbox(script: string, value: unknown, log: (text: string) => void): Promise<unknown> {
	const open = (name: string): never => {
		throw new Error(`It may only transform what it is given, not call caps/${name}.`);
	};
	for await (const output of runInSandbox(script, value, { open, log }, AbortSignal.timeout(LIMIT_MS))) {
		return output;
	}
	throw new Error(`It gave nothing within ${LIMIT_MS / 1000} s.`);
}
