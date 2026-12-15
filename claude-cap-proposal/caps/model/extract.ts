import { z } from 'zod';
import { request } from '@ajit/core/define';
import { notWired } from '../_wire.ts';

// Pulls typed fields out of text with a local model that has no tools. Numbers,
// dates and booleans carry little room for an injected instruction; free-text
// fields carry more, so keep them short and treat them as untrusted.

const Field = z.object({
	name: z.string().regex(/^[a-z][a-zA-Z0-9]*$/),
	kind: z.enum(['number', 'date', 'boolean', 'shortText']),
	describe: z.string().max(200),
});

export default request({
	description: 'Pull named, typed fields out of a piece of text, using a local model with no tools',
	external: false,
	input: z.object({
		text: z.string().max(20_000),
		fields: z.array(Field).min(1).max(10),
	}),
	output: z.object({
		values: z
			.record(z.string(), z.union([z.number(), z.boolean(), z.string().max(120), z.null()]))
			.describe('By field name; null when the text does not say. shortText is at most 120 characters'),
	}),
	run: async () => notWired('a local model with JSON-schema constrained decoding built from `fields`'),
});
