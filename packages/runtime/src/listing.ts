import { capabilityRefText, isBuiltIn, type Agent, type CatalogueEntry, type Schemas } from '@ajit/core';

// What an agent is told of its capabilities: how to call each one, and what
// the user's rules let it do. Worked out from the agent's own answers, so what
// it reads never disagrees with what happens when it tries.

/** What the listing and the shell call each kind of capability, after the wrapper it was made with. */
export const KIND = { one: 'request', many: 'stream', none: 'action' } as const;

/**
 * How capabilities are worded: `full` gives each one's usage and zod source;
 * `slim` gives only its description and how to run it directly.
 */
export type Listing = 'full' | 'slim';

/** Another view of a capability's output, run on the host. */
export type ProjectionListing = {
	name: string;
	description: string;
	/** As zod source. */
	output: string;
	sensitive: boolean;
	/** Whether this agent may read it, which is the point of one that isn't sensitive when its capability is. */
	readable: boolean;
};

/** What an agent reads of one capability. */
export type CapabilityListing = {
	/** "<group>/<name>" */
	name: string;
	group: string;
	description: string;
	kind: (typeof KIND)[keyof typeof KIND];
	effect: 'none' | 'mutating' | 'destructive';
	sensitive: boolean;
	external: boolean;
	untrusted: boolean;
	/** As zod source, which is what agents read and programs are typed by. */
	schemas: Schemas;
	/** `schemas` as one text. */
	schemaSource: string;
	/** How to run it directly, and how to import and call it in a program, ready to copy. */
	usage: string;
	/** What the user's rules stop this agent doing with it. */
	notes: string[];
	projections: ProjectionListing[];
};

/** Every capability `agent` reaches, as it stands now: a rule the user set meanwhile counts. */
export function listCapabilities(agent: Agent): CapabilityListing[] {
	return agent.capabilities().map((cap) => listingOf(cap, agent));
}

function listingOf(cap: CatalogueEntry, agent: Agent): CapabilityListing {
	const { effect, sensitive, external, untrusted, description } = cap.capability;

	const notes: string[] = [];
	if (agent.ruleFor(cap.name, 'change') === 'deny') {
		notes.push('You may not run it: the user denies it to you.');
	}
	if (external && agent.ruleFor(cap.name, 'send') === 'deny') {
		notes.push('You may not call it once you have read private data: the user denies sending it there.');
	}
	if (agent.ruleFor(cap.name, 'read') === 'deny') {
		notes.push('You may not read it: show it with show_view, or read a projection below.');
	}

	const projections = Object.entries(cap.projections).map(([name, projection]) => ({
		name,
		description: projection.description,
		output: projection.output,
		sensitive: projection.sensitive,
		readable: agent.ruleFor(capabilityRefText({ cap: cap.name, projection: name }), 'read') !== 'deny',
	}));

	return {
		name: cap.name,
		group: cap.group,
		description,
		kind: KIND[cap.gives],
		effect,
		sensitive,
		external,
		untrusted,
		schemas: cap.schemas,
		schemaSource: cap.schemaSource,
		usage: usage(cap),
		notes,
		projections,
	};
}

/** One capability as the text an agent reads. */
export function describeCapability(cap: CapabilityListing, listingStyle: Listing): string {
	const flags: string[] = [cap.kind];
	if (cap.effect !== 'none') {
		flags.push(cap.effect);
	}
	if (cap.sensitive) {
		flags.push('sensitive');
	}
	if (cap.external) {
		flags.push('external');
	}
	if (cap.untrusted) {
		flags.push('untrusted');
	}
	const flagText = flags.join(', ');
	const rawNote = cap.notes.join(' ');
	const projections = describeProjections(cap, listingStyle);

	if (listingStyle === 'slim') {
		const directRunLine = cap.usage.split('\n')[1];
		const slimNote = rawNote ? ` ${rawNote}` : '';
		return `- caps/${cap.name} (${flagText}): ${cap.description}.${slimNote} ${directRunLine}${projections}`;
	}
	const fullNote = rawNote ? `\n${rawNote}` : '';
	const schemas = cap.schemaSource ? `\n\n${cap.schemaSource}` : '';
	return `### caps/${cap.name} (${flagText})\n${cap.description}${fullNote}\n\`\`\`ts\n${cap.usage}${schemas}\n\`\`\`${projections}`;
}

function describeProjections(cap: CapabilityListing, listingStyle: Listing): string {
	if (cap.projections.length === 0) {
		return '';
	}
	const lines = cap.projections.map((projection) => {
		let readability = projection.sensitive ? 'sensitive' : 'readable';
		if (!projection.readable) {
			readability = projection.sensitive ? 'sensitive, not readable by you' : 'not readable by you';
		}
		// Indented under its bullet, so a schema over several lines stays in the list.
		const output = listingStyle === 'full' ? `\n    output: ${projection.output.replace(/\n/g, '\n    ')}` : '';
		return `  - ${projection.name} (${readability}): ${projection.description}.${output}`;
	});
	const names = cap.projections.map((projection) => projection.name).join(', ');
	return `\nProjections, same input, imported by name (import { ${names} } from 'caps/${cap.name}'):\n${lines.join('\n')}`;
}

/** "nas/telemetry" → "nasTelemetry", so two groups' capabilities never share a name. A built-in goes by its own. */
export function importName(cap: CatalogueEntry): string {
	if (isBuiltIn(cap)) {
		return cap.name.slice(cap.group.length + 1);
	}
	return cap.name.replace(/[/-](\w)/g, (_match, letter: string) => letter.toUpperCase());
}

type ObjectShape = Record<string, { isOptional?: () => boolean }>;

/** The capability's required input fields, or undefined if it takes no input object. */
function requiredFields(cap: CatalogueEntry): string[] | undefined {
	const input = cap.capability.input as { shape?: ObjectShape } | undefined;
	const shape = input?.shape;
	if (!shape) {
		return undefined;
	}
	const required: string[] = [];
	for (const [field, fieldSchema] of Object.entries(shape)) {
		const isOptional = fieldSchema.isOptional?.() ?? false;
		if (!isOptional) {
			required.push(field);
		}
	}
	return required;
}

/** How to import and call a capability, ready to copy. */
function usage(cap: CatalogueEntry): string {
	const name = importName(cap);
	const fields = requiredFields(cap);
	const takesInput = fields !== undefined;
	const required = fields ?? [];

	let callExpression = `${name}()`;
	let directInput = '';
	if (required.length > 0) {
		const programArgs = required.map((field) => `${field}: …`).join(', ');
		callExpression = `${name}({ ${programArgs} })`;
		const jsonArgs = required.map((field) => `"${field}": …`).join(', ');
		directInput = `, "input": { ${jsonArgs} }`;
	}

	const inProgram = {
		one: `const value = await ${callExpression};`,
		many: `from(${callExpression}).pipe(…)`,
		none: `await ${callExpression};`,
	};
	const remarks: string[] = [];
	if (!takesInput) {
		remarks.push('takes no input');
	}
	if (cap.gives === 'none') {
		remarks.push('gives nothing back');
	}
	let useInProgram = inProgram[cap.gives];
	if (remarks.length > 0) {
		useInProgram += `  // ${remarks.join(', ')}`;
	}

	const directRun = `run_program { "name": "caps/${cap.name}"${directInput} }`;
	return `// run directly:\n${directRun}\n// in a program:\nimport ${name} from 'caps/${cap.name}';\n${useInProgram}`;
}
