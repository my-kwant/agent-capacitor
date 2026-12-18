import { z } from 'zod';
import { zodSource } from '../capability/zod-source.ts';

// What a declassifying program may give. The program declares it, so it is read
// as a claim: rebuilt here from a few kinds, shown to the user, and enforced by
// the host. Anything that could show as narrower than it is gets refused.

type Json = Record<string, unknown>;

export type OutputContract = {
	/** As zod source, for the user. It is what `schema` enforces, no less. */
	source: string;
	schema: z.ZodType;
	/** Whether some part of it is text of any wording, which could carry anything. */
	hasFreeText: boolean;
};

export type ContractResult = { ok: true; contract: OutputContract } | { ok: false; reason: string };

const LIMITS = {
	string: ['minLength', 'maxLength'],
	number: ['minimum', 'maximum'],
	integer: ['minimum', 'maximum'],
	array: ['minItems', 'maxItems'],
} as const;

/** `declared`: a program's output schema as JSON Schema text. */
export function outputContract(declared: string | undefined): ContractResult {
	if (declared === undefined) {
		return { ok: false, reason: 'It needs to say what it gives: export const output = z.object({ … }).' };
	}
	try {
		const narrowed = narrow(JSON.parse(declared));
		const schema = z.fromJSONSchema(narrowed as Parameters<typeof z.fromJSONSchema>[0]);
		return { ok: true, contract: { source: zodSource(schema), schema, hasFreeText: hasFreeText(narrowed) } };
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		return { ok: false, reason: `Its output schema can't be used here: ${why}. Use z.object, z.array, z.enum, z.literal, z.union, z.string, z.number and z.boolean.` };
	}
}

/** The same schema from known keywords only. Descriptions are dropped: they are the agent's words, beside the runtime's question. */
function narrow(schema: unknown): Json {
	if (typeof schema !== 'object' || schema === null) {
		throw new Error('part of it allows anything');
	}
	const given = schema as Json;
	if (Array.isArray(given.anyOf)) {
		return { anyOf: given.anyOf.map(narrow) };
	}
	if (given.const !== undefined) {
		return { const: plainValue(given.const) };
	}
	if (Array.isArray(given.enum)) {
		return { enum: given.enum.map(plainValue) };
	}
	if (Array.isArray(given.type)) {
		return { anyOf: given.type.map((type) => narrow({ ...given, type })) };
	}
	switch (given.type) {
		case 'null':
		case 'boolean':
			return { type: given.type };
		case 'string':
		case 'number':
		case 'integer':
			return { type: given.type, ...limitsOf(given, given.type) };
		case 'array':
			if (given.prefixItems !== undefined) {
				throw new Error('it has a tuple');
			}
			return { type: 'array', items: narrow(given.items), ...limitsOf(given, 'array') };
		case 'object':
			return narrowObject(given);
		default:
			throw new Error('part of it allows anything');
	}
}

function narrowObject(given: Json): Json {
	if (given.additionalProperties !== false) {
		throw new Error('it has an object that takes any key');
	}
	const properties = Object.entries((given.properties ?? {}) as Json).map(([key, property]) => [key, narrow(property)] as const);
	const required = Array.isArray(given.required) ? given.required.map(String) : [];
	return { type: 'object', properties: Object.fromEntries(properties), required, additionalProperties: false };
}

function plainValue(value: unknown): unknown {
	if (value !== null && typeof value === 'object') {
		throw new Error('it has a literal that is not a plain value');
	}
	return value;
}

function limitsOf(given: Json, type: keyof typeof LIMITS): Json {
	const limits: Json = {};
	for (const keyword of LIMITS[type]) {
		const limit = given[keyword];
		// z.int() sets the widest safe whole number, which says nothing.
		if (typeof limit === 'number' && Math.abs(limit) !== Number.MAX_SAFE_INTEGER) {
			limits[keyword] = limit;
		}
	}
	return limits;
}

function hasFreeText(narrowed: Json): boolean {
	if (narrowed.type === 'string') {
		return true;
	}
	const parts = [...((narrowed.anyOf as Json[] | undefined) ?? []), ...Object.values((narrowed.properties as Record<string, Json> | undefined) ?? {})];
	if (narrowed.items) {
		parts.push(narrowed.items as Json);
	}
	return parts.some(hasFreeText);
}
