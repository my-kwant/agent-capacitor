import { z } from 'zod';
import { stream } from '@ajit/core/define';
import { pause, valvePercent } from '../_data.ts';

export default stream({
	description: 'Live opening of the irrigation valve, as the valve reports it',
	external: false,
	output: z.object({ percent: z.number().describe('0 is closed, 100 fully open') }),
	run: async function* (_input, { signal }) {
		for (let i = 0; await pause(i === 0 ? 0 : 300, signal); i++) yield { percent: valvePercent() };
	},
});
