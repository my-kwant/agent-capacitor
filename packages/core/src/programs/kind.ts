import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Gives } from '../capability/define.ts';
import { TSC } from './typecheck.ts';
import { writeTsconfig, type Workspace } from './workspace.ts';

/**
 * What a program gives, read from its types. The probe assigns the answer to a
 * type nothing fits, so tsc's one error names it. Undefined when the types
 * don't say, such as a return type of `any`.
 *
 * Asking tsc for declarations instead would write files outside the home.
 */
export async function kindFromTypes(workspace: Workspace, name: string): Promise<Gives | undefined> {
	const { home } = workspace;
	const probe = `${name}.kind`;
	await writeFile(join(home, `${probe}.ts`), probeSource(name));
	await writeTsconfig(workspace, probe, [`${probe}.ts`]);
	const reported = await promisify(execFile)(TSC, ['-p', `tsconfig.${probe}.json`], { cwd: home, timeout: 60_000 }).then(
		() => '',
		(failure: { stdout?: string }) => failure.stdout ?? '',
	);
	const kind = /Type '"(one|many|none)"' is not assignable to type '"\?"'/.exec(reported)?.[1];
	return kind as Gives | undefined;
}

const probeSource = (name: string) => `import type { Subscribable } from 'a-jit';
import program from './${name}.ts';
type IsAny<T> = 0 extends 1 & T ? true : false;
type KindOfResult<R> = IsAny<R> extends true
	? 'unknown'
	: [R] extends [AsyncIterable<unknown> | Subscribable<any>]
	? 'many'
	: [Awaited<R>] extends [void]
	? 'none'
	: 'one';
type KindOf<P> = IsAny<P> extends true ? 'unknown' : P extends Subscribable<any> ? 'many' : P extends (...args: any[]) => infer R ? KindOfResult<R> : 'unknown';
declare const kind: KindOf<typeof program>;
export const answer: '?' = kind;
`;
