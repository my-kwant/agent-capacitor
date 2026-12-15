import { z } from 'zod';
import { stream } from '@ajit/core/define';
import { pause, soilReading } from '../_data.ts';

export default stream({
	description: 'Live soil moisture of the garden bed',
	external: false,
	output: z.object({ moisturePercent: z.number() }),
	run: async function* (_input, { signal }) {
		for (let i = 0; await pause(i === 0 ? 0 : 500, signal); i++) yield soilReading(i);
	},
});
