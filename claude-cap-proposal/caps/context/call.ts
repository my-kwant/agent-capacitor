import { z } from 'zod';
import { stream } from '@ajit/core/define';
import { notWired } from '../_wire.ts';

// Whether the user is in a call, read from which devices are open, not from
// anything said. The cheapest strong signal for "don't speak now".

export default stream({
	description: 'Whether the microphone or camera is in use, i.e. whether the user is likely in a call',
	external: false,
	output: z.object({
		inCall: z.boolean(),
		microphone: z.boolean(),
		camera: z.boolean(),
	}),
	run: async function* () {
		notWired('PipeWire/PulseAudio source-output and /dev/video* usage');
	},
});
