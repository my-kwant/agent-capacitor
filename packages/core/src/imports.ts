import { basename, dirname, resolve, sep } from 'node:path';

// What a program or a view may import, decided in one place. The same rule
// runs three times:
//   1. On the source, when a program or view is saved, before any tool reads
//      a file (`importsRefused`). A refused import is reported and nothing is
//      written or typechecked.
//   2. On the files the typecheck read (`outsideFiles`). The scan matches
//      text, so this catches anything it misses: if tsc read a file it
//      shouldn't have, its output is withheld.
//   3. On each import, when a program is bundled (programs.ts).

/** Lowercase letters, digits and "-": the name of a program in an agent's home. */
export const PROGRAM_NAME = /^[a-z][a-z0-9-]{0,40}$/;

/** React by any of its names, and Preact itself for views written before React. */
const REACT = /^(react(\/jsx-runtime)?|react-dom(\/client)?|preact(\/hooks|\/jsx-runtime|\/compat(\/jsx-runtime|\/client)?)?)$/;

/** "caps/<group>/<name>": whether the group was granted is for the typecheck and the runtime to say. */
const CAPABILITY = /^caps\/[\w-]+\/[\w-]+(\.ts|\.js)?$/;

export type ImportRule =
	/** A program in `home`. RxJS is allowed only in the RxJS program style. */
	| { kind: 'program'; home: string; rxjs: boolean }
	/** A view: React, and the libraries its setup adds. */
	| { kind: 'view'; modules: readonly string[] };

/**
 * Why `specifier`, imported by a file in `importerDir`, is refused, or
 * undefined if it is allowed.
 */
export function importRefusal(specifier: string, importerDir: string, rule: ImportRule): string | undefined {
	if (rule.kind === 'view') {
		if (REACT.test(specifier) || rule.modules.includes(specifier)) {
			return undefined;
		}
		const allowed = ['react', ...rule.modules].map((module) => `"${module}"`).join(', ');
		return `Views may only import ${allowed}, not "${specifier}".`;
	}

	const isZod = /^zod(\/|$)/.test(specifier);
	const isRxjs = rule.rxjs && /^rxjs(\/|$)/.test(specifier);
	if (specifier === 'a-jit' || isZod || isRxjs || CAPABILITY.test(specifier)) {
		return undefined;
	}
	if (specifier.startsWith('.') && isProgramInHome(resolve(importerDir, specifier), rule.home)) {
		return undefined;
	}
	const packages = rule.rxjs ? '"a-jit", "zod", "rxjs"' : '"a-jit", "zod"';
	return `A program can import only ${packages}, "caps/<group>/<name>" and other programs in its own home ("./<name>"), not "${specifier}".`;
}

/** Whether `path` names a program directly in `home`: not a folder in it, not a file of another kind. */
function isProgramInHome(path: string, home: string): boolean {
	const withoutExtension = path.replace(/\.(ts|js)$/, '');
	return dirname(withoutExtension) === home && PROGRAM_NAME.test(basename(withoutExtension));
}

/**
 * Everything `source` may import, found by matching text. It errs towards
 * finding too much: an import inside a comment or a string counts, since
 * missing one is worse than refusing one.
 */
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

/**
 * Why `source` may not be saved, one reason a line, or none. Triple-slash
 * references are refused outright: they name files and types for the
 * typecheck to read, and a program or view never needs one.
 */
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

/**
 * The files in tsc's `--listFiles` output that it should not have read, or
 * none. Libraries in node_modules are allowed: they are public code.
 */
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
