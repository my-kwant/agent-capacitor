import { z } from 'zod';
import { stream } from '@ajit/core/define';

export default stream({
	description: 'Counts up, every 10 ms, with a projection of each count',
	external: false,
	output: z.object({ n: z.number() }),
	run: async function* (_input, { signal }) {
		for (let n = 0; !signal.aborted; n++) {
			yield { n };
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
	},
	projections: {
		timesFive: {
			description: 'Each count times five',
			output: z.object({ n: z.number() }),
			transform: ({ n }) => ({ n: n * 5 }),
		},
	},
});
