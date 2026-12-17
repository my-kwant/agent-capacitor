import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { BUILT_IN_GROUP, BUILT_INS } from '../capability/built-ins.ts';
import { withHints } from './hints.ts';
import { outsideFiles, programsAmong } from './imports.ts';
import { BUILT_IN_FOLDER, DEFINE, type Workspace } from './workspace.ts';

const require = createRequire(import.meta.url);
export const TSC = join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');

export type CheckResult = { ok: true } | { ok: false; errors: string };

/** `programs`: every program in the home that tsc read, so what `result` could tell about. */
export type Checked = { result: CheckResult; programs: string[] };

/**
 * Runs tsc over `tsconfig.<name>.json`. If tsc read a file the agent may not
 * import, its output is withheld: the errors would describe that file.
 */
export async function typecheck({ home, caps, groups }: Workspace, name: string, timeoutMs = 60_000): Promise<Checked> {
	let output: string;
	let passed: boolean;
	let finished = true;
	try {
		const result = await promisify(execFile)(TSC, ['-p', `tsconfig.${name}.json`, '--listFiles'], { cwd: home, timeout: timeoutMs });
		output = `${result.stdout}${result.stderr}`;
		passed = true;
	} catch (err) {
		const { stdout = '', stderr = '', message, code } = err as { stdout?: string; stderr?: string; message: string; code?: unknown };
		output = `${stdout}${stderr}` || message;
		passed = false;
		// Without an exit code it was stopped or never started, so its errors may not be all of them.
		finished = typeof code === 'number';
	}

	const lines = output.split('\n');
	const listed = lines.filter((line) => line.startsWith('/'));
	const programs = programsAmong(listed, home);
	const capsFolder = await realpath(caps);
	const readable = { home, groups: [...groups, BUILT_IN_GROUP], caps: capsFolder, files: [await realpath(DEFINE), ...(await builtInFiles())] };
	if (outsideFiles(listed, readable).length > 0) {
		const errors = 'It reaches a file outside your home and your capabilities, so it was not checked. Import only what your prompt lists.';
		return { result: { ok: false, errors }, programs };
	}

	if (passed) {
		return { result: { ok: true }, programs };
	}
	if (!finished) {
		return { result: { ok: false, errors: 'The check did not finish. Try again.' }, programs };
	}
	const reported = lines.filter((line) => line.trim() && (!line.startsWith('/') || line.includes('): error TS')));
	const counted = errorsThatCount(reported, home, capsFolder);
	if (reported.length > 0 && counted.length === 0) {
		return { result: { ok: true }, programs };
	}
	// TypeScript prints whole zod types; the start of each line says what is wrong.
	const errors = counted
		.map((line) => shortenLine(line, 320))
		.slice(0, 12)
		.join('\n')
		.trim();
	return { result: { ok: false, errors: withHints(errors) }, programs };
}

async function builtInFiles(): Promise<string[]> {
	const folder = await realpath(BUILT_IN_FOLDER);
	return Object.keys(BUILT_INS).map((name) => join(folder, `${name}.ts`));
}

/**
 * tsc's errors without those in a capability's own file. The agent can't fix
 * that file, and a view is checked without the Node types it may need. An error
 * that names no file counts.
 */
export function errorsThatCount(lines: readonly string[], home: string, caps: string): string[] {
	let inCapability = false;
	return lines.filter((line) => {
		// An indented line explains the error above it.
		if (!/^\s/.test(line)) {
			const file = /^(.+?)\(\d+,\d+\): error TS/.exec(line)?.[1];
			inCapability = file !== undefined && resolve(home, file).startsWith(caps + sep);
		}
		return !inCapability;
	});
}

function shortenLine(line: string, maxLength: number): string {
	if (line.length <= maxLength) {
		return line;
	}
	return `${line.slice(0, maxLength)} …`;
}
