import { basename, dirname, resolve, sep } from 'node:path';

// What a program or a view may import. README.md says when each check runs.

/** Lowercase letters, digits and "-": the name of a program in an agent's home. */
export const PROGRAM_NAME = /^[a-z][a-z0-9-]{0,40}$/;

/** React by any of its names, and Preact itself for views written before React. */
const REACT = /^(react(\/jsx-runtime)?|react-dom(\/client)?|preact(\/hooks|\/jsx-runtime|\/compat(\/jsx-runtime|\/client)?)?)$/;

/** "caps/<group>/<name>": whether the group was granted is for the typecheck and the gate to say. */
const CAPABILITY = /^caps\/[\w-]+\/[\w-]+(\.ts|\.js)?$/;

export type ImportRule =
	| { kind: 'program'; home: string }
	/** `modules`: what its setup adds to React. */
	| { kind: 'view'; modules: readonly string[]; calls?: 'none' | 'capabilities' };

/** Why `specifier`, imported by a file in `importerDir`, is refused; undefined if allowed. */
export function importRefusal(specifier: string, importerDir: string, rule: ImportRule): string | undefined {
	if (rule.kind === 'view') {
		if (REACT.test(specifier) || rule.modules.includes(specifier)) {
			return undefined;
		}
		const callsCapabilities = rule.calls === 'capabilities';
		if (callsCapabilities && CAPABILITY.test(specifier)) {
			return undefined;
		}
		const allowed = ['react', ...rule.modules].map((module) => `"${module}"`);
		if (callsCapabilities) {
			allowed.push('"caps/<group>/<name>"');
		}
		return `Views may only import ${allowed.join(', ')}, not "${specifier}".`;
	}

	const isZod = /^zod(\/|$)/.test(specifier);
	const isRxjs = /^rxjs(\/|$)/.test(specifier);
	if (specifier === 'a-jit' || isZod || isRxjs || CAPABILITY.test(specifier)) {
		return undefined;
	}
	if (specifier.startsWith('.') && isProgramInHome(resolve(importerDir, specifier), rule.home)) {
		return undefined;
	}
	const packages = '"a-jit", "zod", "rxjs"';
	return `A program can import only ${packages}, "caps/<group>/<name>" and other programs in its own home ("./<name>"), not "${specifier}".`;
}

/** Whether `path` names a program directly in `home`: not a folder in it, not a file of another kind. */
function isProgramInHome(path: string, home: string): boolean {
	const withoutExtension = path.replace(/\.(ts|js)$/, '');
	return dirname(withoutExtension) === home && PROGRAM_NAME.test(basename(withoutExtension));
}

/** The names of the programs in `home` among `files`. */
export function programsAmong(files: readonly string[], home: string): string[] {
	return files.filter((file) => isProgramInHome(file, home)).map((file) => basename(file, '.ts'));
}

/** Every import in `source`, by matching text. One in a comment or string counts: missing one is worse. */
export function importSpecifiers(source: string): string[] {
	const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
	const patterns = [
		/\bfrom\s*(['"])(.*?)\1/g, // import … from, export … from
		/\bimport\s*(['"])(.*?)\1/g, // import 'x'
		/\bimport\s*\(\s*(['"`])(.*?)\1/g, // import('x'), as a call or a type
		/\brequire\s*\(\s*(['"`])(.*?)\1/g, // import x = require('x')
	];
	const found = new Set<string>();
	for (const text of [source, withoutComments]) {
		for (const pattern of patterns) {
			for (const match of text.matchAll(pattern)) {
				found.add(match[2]!);
			}
		}
	}
	return [...found];
}

/** Why `source` may not be saved, or nothing. Triple-slash references count: they name files for tsc to read. */
export function importsRefused(source: string, importerDir: string, rule: ImportRule): string[] {
	const reasons: string[] = [];
	if (/^\s*\/\/\/\s*<reference\b/m.test(source)) {
		reasons.push('/// <reference> lines are not allowed.');
	}
	for (const specifier of importSpecifiers(source)) {
		const reason = importRefusal(specifier, importerDir, rule);
		if (reason) {
			reasons.push(reason);
		}
	}
	return reasons;
}

/** Where the typecheck may read: whatever the agent may import, and what those depend on. */
export type ReadableFiles = {
	home: string;
	/** Groups the agent was given: their stubs in the home's .caps folder. */
	groups: readonly string[];
	/** The capabilities' folder, whose files the stubs import. */
	caps: string;
	/** Single files outside those, such as the "a-jit" types. */
	files: readonly string[];
};

/** The files tsc listed that it should not have read. node_modules is allowed: it is public code. */
export function outsideFiles(listed: readonly string[], readable: ReadableFiles): string[] {
	const { home, groups, caps, files } = readable;
	const allowedFolders = [caps + sep, ...groups.map((group) => [home, '.caps', group].join(sep) + sep)];
	return listed.filter((file) => {
		if (file.includes(`${sep}node_modules${sep}`) || files.includes(file)) {
			return false;
		}
		if (allowedFolders.some((folder) => file.startsWith(folder))) {
			return false;
		}
		const inHomeItself = dirname(file) === home;
		return !inHomeItself;
	});
}
