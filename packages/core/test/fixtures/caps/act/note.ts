import { z } from 'zod';
import { action } from '@ajit/core/define';

const state = ((globalThis as unknown as Record<string, { notes: string[] }>).__notes ??= { notes: [] });

// Something done, not read, and harmless to repeat: it gives nothing back.
export default action({
	description: 'Add a line to the notebook',
	effect: 'none',
	external: false,
	input: z.object({ text: z.string() }),
	run: async ({ text }) => {
		state.notes.push(text);
	},
});
