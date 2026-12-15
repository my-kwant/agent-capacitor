import { z } from 'zod';
import { request } from '@ajit/core/define';
import { Room } from '../_types.ts';
import { notWired } from '../_wire.ts';

export default request({
	description: 'Turn the lights in a room on or off, or set their brightness',
	effect: 'mutating',
	external: false,
	input: z.object({
		room: Room,
		on: z.boolean(),
		brightnessPercent: z.number().int().min(1).max(100).optional(),
	}),
	output: z.object({ room: Room, on: z.boolean() }),
	run: async () => notWired('Home Assistant light.turn_on / light.turn_off by area'),
});
