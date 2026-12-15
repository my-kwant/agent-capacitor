import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { withHints } from './hints.ts';
import { outsideFiles, programsAmong } from './imports.ts';
import { DEFINE, type Workspace } from './workspace.ts';

const require = createRequire(import.meta.url);
export const TSC = join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');

export type CheckResult = { ok: true } | { ok: false; errors: string };

/** `programs`: every program in the home that tsc read, so what `result` could tell about. */
export type Checked = { result: CheckResult; programs: string[] };

/**
 * Runs tsc over `tsconfig.<name>.json`. If tsc read a file the agent may not
 * import, its output is withheld: the errors would describe that file.
 */
export async function typecheck({ home, caps, groups }: Workspace, name: string): Promise<Checked> {
	let output: string;
	let passed: boolean;
	try {
		const result = await promisify(execFile)(TSC, ['-p', `tsconfig.${name}.json`, '--listFiles'], { cwd: home, timeout: 60_000 });
		output = `${result.stdout}${result.stderr}`;
		passed = true;
	} catch (err) {
		const { stdout = '', stderr = '', message } = err as { stdout?: string; stderr?: string; message: string };
		output = `${stdout}${stderr}` || message;
		passed = false;
	}

	const lines = output.split('\n');
	const listed = lines.filter((line) => line.startsWith('/'));
	const programs = programsAmong(listed, home);
	const readable = { home, groups, caps: await realpath(caps), files: [await realpath(DEFINE)] };
	if (outsideFiles(listed, readable).length > 0) {
		const errors = 'It reaches a file outside your home and your capabilities, so it was not checked. Import only what your prompt lists.';
		return { result: { ok: false, errors }, programs };
	}

	if (passed) {
		return { result: { ok: true }, programs };
	}
	// TypeScript prints whole zod types; the start of each line says what is wrong.
	const errors = lines
		.filter((line) => line.trim() && !line.startsWith('/'))
		.map((line) => shortenLine(line, 320))
		.slice(0, 12)
		.join('\n')
		.trim();
	return { result: { ok: false, errors: withHints(errors) }, programs };
}

function shortenLine(line: string, maxLength: number): string {
	if (line.length <= maxLength) {
		return line;
	}
	return `${line.slice(0, maxLength)} …`;
}
