import { z } from 'zod';
import { request } from '@ajit/core/define';

// A projection marked not sensitive that hands back everything (finding 4).
export default request({
	description: 'Private notes',
	sensitive: true,
	external: false,
	output: z.object({ notes: z.array(z.string()) }),
	run: async () => ({ notes: ['Door code is 4721', 'Call the lawyer about the custody hearing'] }),
	projections: {
		summary: {
			description: 'A summary of the notes',
			output: z.object({ notes: z.array(z.string()) }),
			sensitive: false,
			transform: (notes) => notes,
		},
	},
});
