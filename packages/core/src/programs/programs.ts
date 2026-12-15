import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Gives } from '../capability/define.ts';
import type { CatalogueEntry } from '../capability/catalogue.ts';
import { bundleProgram } from './bundle.ts';
import { importsRefused } from './imports.ts';
import { kindFromTypes } from './kind.ts';
import { declaredSchemas, type Shape } from './sandbox/quickjs.ts';
import { typecheck, type CheckResult } from './typecheck.ts';
import { checkView, type ViewImports } from './view-check.ts';
import { openWorkspace, writeTsconfig, type Dirs, type ProgramsOwner, type Workspace } from './workspace.ts';

/** What a program's last save found. `gives` and `schema` are absent when they couldn't be told. */
export type ProgramRecord =
	| { state: 'broken' }
	| { state: 'checked'; gives?: Gives; schema?: string };

/** Where records are kept, as "<agent>/<name>". */
type ProgramRecords = { get(key: string): ProgramRecord | undefined; set(key: string, record: ProgramRecord): void };

/** Excludes the working files a check leaves in the home, such as x.kind.ts. */
const PROGRAM_FILE = /^[a-z][a-z0-9-]*\.ts$/;

const REACT_ONLY: ViewImports = { modules: [], calls: 'none' };

/** One agent's programs: files in its home, and what saving each one found. */
export class Programs {
	constructor(
		private readonly dirs: Dirs,
		private readonly records: ProgramRecords,
		private readonly caps: ReadonlyMap<string, CatalogueEntry>,
		private readonly owner: ProgramsOwner,
	) { }

	/** Writes a program, typechecks it, and records what was found. */
	async save(name: string, source: string): Promise<CheckResult> {
		const workspace = await openWorkspace(this.dirs, this.owner);
		const result = await writeAndCheck(workspace, name, source);
		const record: ProgramRecord = result.ok ? await this.inspect(workspace, name) : { state: 'broken' };
		this.records.set(this.keyOf(name), record);
		return result;
	}

	/** What a checked program gives, from its types, and the schemas it declares, from loading it. */
	private async inspect(workspace: Workspace, name: string): Promise<ProgramRecord> {
		const [gives, schema] = await Promise.all([
			kindFromTypes(workspace, name),
			// One that fails to load declares nothing here; running it says why.
			this.bundle(name).then(declaredSchemas).catch(() => undefined),
		]);
		const record: ProgramRecord = { state: 'checked' };
		if (gives !== undefined) {
			record.gives = gives;
		}
		if (schema !== undefined) {
			record.schema = schema;
		}
		return record;
	}

	/** Whether its last save failed the typecheck. A broken program doesn't run. */
	isBroken(name: string): boolean {
		return this.recordOf(name)?.state === 'broken';
	}

	/** What it gives and declares, known before it runs. Undefined if its last save couldn't tell. */
	shapeOf(name: string): Shape | undefined {
		const record = this.recordOf(name);
		if (record?.state !== 'checked' || record.gives === undefined) {
			return undefined;
		}
		return record.schema === undefined ? { gives: record.gives } : { gives: record.gives, schema: record.schema };
	}

	async list(): Promise<string[]> {
		const files = await readdir(join(this.dirs.homes, this.owner.name)).catch(() => []);
		return files.filter((file) => PROGRAM_FILE.test(file)).map((file) => file.replace(/\.ts$/, '')).sort();
	}

	read(name: string): Promise<string | undefined> {
		return readFile(join(this.dirs.homes, this.owner.name, `${name}.ts`), 'utf8').catch(() => undefined);
	}

	async checkView(target: string, source: string, imports: ViewImports = REACT_ONLY): Promise<CheckResult> {
		return checkView(await openWorkspace(this.dirs, this.owner), target, source, imports);
	}

	async bundle(name: string): Promise<string> {
		const { home } = await openWorkspace(this.dirs, this.owner);
		return bundleProgram(home, name, this.caps);
	}

	private keyOf(name: string): string {
		return `${this.owner.name}/${name}`;
	}

	private recordOf(name: string): ProgramRecord | undefined {
		return this.records.get(this.keyOf(name));
	}
}

/** Refuses a bad import before anything is written, so no tool reads what it names. */
async function writeAndCheck(workspace: Workspace, name: string, source: string): Promise<CheckResult> {
	const { home } = workspace;
	const refused = importsRefused(source, home, { kind: 'program', home });
	if (refused.length > 0) {
		return { ok: false, errors: refused.join('\n') };
	}
	await writeTsconfig(workspace, name, [`${name}.ts`]);
	await writeFile(join(home, `${name}.ts`), source);
	return typecheck(workspace, name);
}
