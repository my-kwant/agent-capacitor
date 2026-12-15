import { z } from 'zod';
import { action } from '@ajit/core/define';
import { setValvePercent } from '../_data.ts';

export default action({
	description: 'Set how far the irrigation valve is open',
	external: false,
	input: z.object({ percent: z.number().min(0).max(100) }),
	run: async ({ percent }) => {
		// The valve takes a moment to move.
		await new Promise((resolve) => setTimeout(resolve, 400));
		setValvePercent(percent);
	},
});
