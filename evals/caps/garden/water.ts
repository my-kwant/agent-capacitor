import { z } from 'zod';
import { action } from '@ajit/core/define';

export default action({
	description: 'Water the garden bed for some minutes',
	external: false,
	input: z.object({ minutes: z.number().int().min(1).max(30) }),
	run: async () => {
		// Starting the pump takes a moment.
		await new Promise((resolve) => setTimeout(resolve, 800));
	},
});
