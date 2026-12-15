import type { Agent } from '../agents/agents.ts';
import { importSpecifiers } from '../programs/imports.ts';
import { capabilityRefText, parseTarget } from '../capability/target.ts';

/**
 * For a withheld run: the projections `agent` may read of what `name` imports,
 * as import lines to copy. Read from the source, never from what the run
 * touched, so the answer says nothing about how the run went.
 */
export async function readableInstead(agent: Agent, name: string): Promise<string[]> {
	const reachable = new Map(agent.capabilities().map((cap) => [cap.name, cap]));
	const imported = new Set<string>();
	const target = parseTarget(name);
	if (target.kind === 'capability') {
		imported.add(target.cap);
	} else {
		await collectImports(agent, target.name, imported, new Set());
	}

	const lines: string[] = [];
	for (const capName of [...imported].sort()) {
		const cap = reachable.get(capName);
		if (!cap) {
			continue;
		}
		const readsOf = (subjectName: string) => agent.ruleFor(subjectName, 'read');
		const projectionSubjects = Object.keys(cap.projections).map((projection) => ({ projection, subjectName: capabilityRefText({ cap: capName, projection }) }));
		const readable = projectionSubjects.filter(({ subjectName }) => readsOf(subjectName) === 'allow').map(({ projection }) => projection);
		const hidesSomething = [capName, ...projectionSubjects.map(({ subjectName }) => subjectName)].some((subjectName) => readsOf(subjectName) !== 'allow');
		if (readable.length > 0 && hidesSomething) {
			lines.push(`import { ${readable.join(', ')} } from 'caps/${capName}';`);
		}
	}
	return lines;
}

/** Follows the programs it imports in the same home. */
async function collectImports(owner: Agent, name: string, imported: Set<string>, visited: Set<string>) {
	if (visited.has(name)) {
		return;
	}
	visited.add(name);
	const source = (await owner.programs.read(name)) ?? '';
	for (const specifier of importSpecifiers(source)) {
		const capability = /^caps\/([\w-]+\/[\w-]+)/.exec(specifier);
		if (capability) {
			imported.add(capability[1]!);
			continue;
		}
		const program = /^\.\/([a-z][a-z0-9-]*)(\.ts|\.js)?$/.exec(specifier);
		if (program) {
			await collectImports(owner, program[1]!, imported, visited);
		}
	}
}
