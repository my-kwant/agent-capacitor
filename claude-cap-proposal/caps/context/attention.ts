import { z } from 'zod';
import { stream } from '@ajit/core/define';
import { notWired } from '../_wire.ts';

// Gaze from the desk camera, about the user only. The frames never leave the
// gaze model: this capability gives where attention is, not what the camera saw.

export default stream({
	description: 'Whether the user is looking at a screen, and for how long',
	sensitive: true,
	external: false,
	output: z.object({
		atScreen: z.boolean(),
		screen: z.enum(['main', 'side', 'laptop']).optional().describe('Which screen, when atScreen'),
		forSec: z.number().describe('Seconds in the current state'),
	}),
	run: async function* () {
		notWired('a local gaze model over the desk camera');
	},
	projections: {
		present: {
			description: 'Only whether the user is at the screen',
			output: z.object({ atScreen: z.boolean() }),
			sensitive: false, // one bit, about the user, to the user's own agent
			transform: ({ atScreen }) => ({ atScreen }),
		},
	},
});
