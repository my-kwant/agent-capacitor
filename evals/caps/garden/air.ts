import { z } from 'zod';
import { stream } from '@ajit/core/define';
import { airReading, pause } from '../_data.ts';

export default stream({
	description: 'Live air temperature and humidity in the garden',
	external: false,
	output: z.object({ celsius: z.number(), humidityPercent: z.number() }),
	run: async function* (_input, { signal }) {
		for (let i = 0; await pause(i === 0 ? 0 : 500, signal); i++) yield airReading(i);
	},
});
