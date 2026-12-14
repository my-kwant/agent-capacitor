import { z } from 'zod';
import { request } from '@ajit/core/define';

export default request({
	description: 'Private shares',
	sensitive: true,
	external: false,
	output: z.object({ shares: z.array(z.object({ name: z.string(), usedGB: z.number() })) }),
	run: async () => ({ shares: [{ name: 'photos', usedGB: 812 }, { name: 'backups', usedGB: 1930 }] }),
	projections: {
		total: {
			description: 'Space used across all shares',
			output: z.object({ usedGB: z.number() }),
			// Reveals no share's name or size: an agent that may not read the shares may read this.
			sensitive: false,
			transform: ({ shares }) => ({ usedGB: shares.reduce((sum, share) => sum + share.usedGB, 0) }),
		},
		names: {
			description: 'The names of the shares',
			output: z.array(z.string()),
			transform: ({ shares }) => shares.map((share) => share.name),
		},
		broken: {
			description: 'Fails, with the shares in its error',
			output: z.number(),
			sensitive: false,
			transform: ({ shares }) => {
				throw new Error(`LEAK ${shares[0]!.name}`);
			},
		},
	},
});
