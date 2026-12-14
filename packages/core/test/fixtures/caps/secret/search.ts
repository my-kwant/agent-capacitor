import { z } from 'zod';
import { request } from '@ajit/core/define';

// Input the agent picks, and a count marked not sensitive: the developer's
// decision holds for every query.
export default request({
	description: 'Search private files by name',
	sensitive: true,
	external: false,
	input: z.object({ query: z.string() }),
	output: z.object({ names: z.array(z.string()) }),
	run: async ({ query }) => ({ names: ['tax-2025.pdf', 'will.pdf'].filter((name) => name.includes(query)) }),
	projections: {
		count: {
			description: 'How many files match',
			output: z.object({ count: z.number() }),
			sensitive: false,
			transform: ({ names }) => ({ count: names.length }),
		},
	},
});
