import { z } from 'zod';
import { request } from '@ajit/core/define';

export default request({
	description: 'Private shares on the NAS and the space each uses',
	sensitive: true,
	external: false,
	output: z.object({ shares: z.array(z.object({ name: z.string(), usedGB: z.number() })) }),
	run: async () => ({ shares: [{ name: 'photos', usedGB: 812 }, { name: 'backups', usedGB: 1930 }] }),
	projections: {
		total: {
			description: 'Space used across all shares',
			output: z.object({ usedGB: z.number() }),
			// Reveals no share's name or size.
			sensitive: false,
			transform: ({ shares }) => ({ usedGB: shares.reduce((sum, share) => sum + share.usedGB, 0) }),
		},
	},
});
