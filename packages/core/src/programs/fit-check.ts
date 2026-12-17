import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseTarget } from '../capability/target.ts';
import { typecheck, type Checked } from './typecheck.ts';
import { writeTsconfig, type Workspace } from './workspace.ts';

/** Typechecks that `program` can take what `trigger` gives. Each is a program or "caps/…". One that takes no input fits any trigger. */
export async function checkFit(workspace: Workspace, trigger: string, program: string): Promise<Checked> {
	const name = `fit.${fileName(trigger)}.${fileName(program)}`;
	await writeFile(join(workspace.home, `${name}.ts`), fitSource(importOf(trigger), importOf(program)));
	await writeTsconfig(workspace, name, [`${name}.ts`]);
	return typecheck(workspace, name);
}

function fileName(target: string): string {
	return target.replace(/\//g, '-');
}

function importOf(target: string): string {
	return parseTarget(target).kind === 'capability' ? target : `./${target}.ts`;
}

const fitSource = (trigger: string, program: string) => `import type { OutputOf } from 'a-jit';
import type Trigger from ${JSON.stringify(trigger)};
import type Program from ${JSON.stringify(program)};
type TakesWhatTheTriggerGives = (value: OutputOf<typeof Trigger>) => unknown;
export const attached: TakesWhatTheTriggerGives = null as unknown as typeof Program;
`;
