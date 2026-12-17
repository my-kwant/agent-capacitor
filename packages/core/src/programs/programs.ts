import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Gives } from '../capability/define.ts';
import type { CatalogueEntry } from '../capability/catalogue.ts';
import { parseTarget } from '../capability/target.ts';
import { Labels } from '../policy/labels.ts';
import { bundleProgram, type Script } from './bundle.ts';
import { checkFit } from './fit-check.ts';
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

type Table<Value> = { get(key: string): Value | undefined; set(key: string, value: Value): void };

/** Both keyed "<agent>/<name>". `authored`: what each program's agent held when it wrote it. */
type ProgramTables = { readonly programs: Table<ProgramRecord>; readonly authored: Table<Labels> };

/** What writes the programs: the owner's conversation. */
export type Author = {
	readonly holds: Labels;
	/** Adds `labels` to what it holds, if it may read that without asking; says whether it did. */
	takeIn(labels: Labels): Promise<boolean>;
};

/**
 * A program ready to run, or why it doesn't build. `labels`: its own and that of the
 * programs it imports. `error` can quote them, so it has the same.
 */
export type Bundle = { labels: Labels } & (({ ok: true } & Script) | { ok: false; error: string });

/** Something to run later as it is now, whatever is saved meanwhile. A capability has only one version. */
export type Kept =
	| { kind: 'capability'; name: string }
	| { kind: 'program'; name: string; bundle: Bundle & { ok: true }; shape: Shape | undefined };

/** Excludes the working files a check leaves in the home, such as x.kind.ts. */
const PROGRAM_FILE = /^[a-z][a-z0-9-]*\.ts$/;

const REACT_ONLY: ViewImports = { modules: [], calls: 'none' };

/** One agent's programs: files in its home, and what saving each one found. */
export class Programs {
	constructor(
		private readonly dirs: Dirs,
		private readonly tables: ProgramTables,
		private readonly caps: ReadonlyMap<string, CatalogueEntry>,
		private readonly owner: ProgramsOwner,
		private readonly author: Author,
	) { }

	/** Writes a program, typechecks it, and records what was found and what its author held. */
	async save(name: string, source: string): Promise<CheckResult> {
		const written = this.author.holds;
		const workspace = await openWorkspace(this.dirs, this.owner);
		const refused = importsRefused(source, workspace.home, { kind: 'program', home: workspace.home });
		if (refused.length > 0) {
			// Nothing is written, so no tool reads what it names, and the old source keeps its labels.
			return this.record(name, { ok: false, errors: refused.join('\n') }, workspace);
		}

		// Until the new source is in place and checked, it counts as both.
		this.tables.authored.set(this.keyOf(name), this.labelsOf(name).plus(written));
		await writeTsconfig(workspace, name, [`${name}.ts`]);
		await writeFile(join(workspace.home, `${name}.ts`), source);
		const { result, programs } = await typecheck(workspace, name);
		const imported = programs.filter((program) => program !== name);
		const buildable = await this.buildOn(imported);
		this.tables.authored.set(this.keyOf(name), written.plus(this.labelsOfAll(imported)));
		return this.record(name, buildable.ok ? result : buildable, workspace);
	}

	private async record(name: string, result: CheckResult, workspace: Workspace): Promise<CheckResult> {
		const record: ProgramRecord = result.ok ? await this.inspect(workspace, name) : { state: 'broken' };
		this.tables.programs.set(this.keyOf(name), record);
		return result;
	}

	/** What the agent held when it wrote `name`. */
	labelsOf(name: string): Labels {
		return this.tables.authored.get(this.keyOf(name)) ?? Labels.unknown;
	}

	private labelsOfAll(names: readonly string[]): Labels {
		return names.reduce((labels, name) => labels.plus(this.labelsOf(name)), Labels.none);
	}

	/**
	 * Whether the agent may build on `names`. A check's result can give away a
	 * constant in what it read, so the agent takes in their labels, or gets
	 * this refusal in place of the result.
	 */
	private async buildOn(names: readonly string[]): Promise<CheckResult> {
		const refused: string[] = [];
		for (const name of names) {
			if (!(await this.author.takeIn(this.labelsOf(name)))) {
				refused.push(name);
			}
		}
		if (refused.length === 0) {
			return { ok: true };
		}
		const files = refused.map((name) => `~/${name}.ts`).join(', ');
		return { ok: false, errors: `${files} may hold data this conversation has not been given. Run it first, so the user can decide, or write what you need again.` };
	}

	/** What a checked program gives, from its types, and the schemas it declares, from loading it. */
	private async inspect(workspace: Workspace, name: string): Promise<ProgramRecord> {
		const [gives, schema] = await Promise.all([
			kindFromTypes(workspace, name),
			// One that fails to load declares nothing here; running it says why.
			this.bundle(name).then((bundle) => (bundle.ok ? declaredSchemas(bundle.script) : undefined)).catch(() => undefined),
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
		const { result, programs } = await checkView(await openWorkspace(this.dirs, this.owner), target, source, imports);
		const buildable = await this.buildOn(programs);
		return buildable.ok ? result : buildable;
	}

	/** Whether `program` can take what `trigger` gives. */
	async checkFit(trigger: string, program: string): Promise<CheckResult> {
		const { result, programs } = await checkFit(await openWorkspace(this.dirs, this.owner), trigger, program);
		const buildable = await this.buildOn(programs);
		return buildable.ok ? result : buildable;
	}

	/** `target`, a program or "caps/…", as it is now. */
	async keep(target: string): Promise<{ ok: true; kept: Kept } | { ok: false }> {
		if (parseTarget(target).kind === 'capability') {
			return { ok: true, kept: { kind: 'capability', name: target } };
		}
		const bundle = await this.bundle(target);
		if (!bundle.ok) {
			return { ok: false };
		}
		return { ok: true, kept: { kind: 'program', name: target, bundle, shape: this.shapeOf(target) } };
	}

	async bundle(name: string): Promise<Bundle> {
		const { home } = await openWorkspace(this.dirs, this.owner);
		const { programs, ...built } = await bundleProgram(home, name, this.caps);
		return { ...built, labels: this.labelsOfAll(programs) };
	}

	private keyOf(name: string): string {
		return `${this.owner.name}/${name}`;
	}

	private recordOf(name: string): ProgramRecord | undefined {
		return this.tables.programs.get(this.keyOf(name));
	}
}
