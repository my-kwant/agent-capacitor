import { z } from 'zod';
import { stream } from '@ajit/core/define';

const state = ((globalThis as unknown as Record<string, { given: number; open: number }>).__flood ??= { given: 0, open: 0 });

// Gives values far faster than a program that waits between them can read.
export default stream({
	description: 'Counts up as fast as it can',
	external: false,
	output: z.object({ n: z.number() }),
	run: async function* (_input, { signal }) {
		state.open++;
		try {
			for (let n = 0; !signal.aborted && n < 1_000_000; n++) {
				state.given++;
				yield { n };
				if (n % 100 === 0) {
					await new Promise((resolve) => setImmediate(resolve));
				}
			}
		} finally {
			state.open--;
		}
	},
});
