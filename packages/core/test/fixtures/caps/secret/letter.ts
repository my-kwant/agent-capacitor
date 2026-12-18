import { z } from 'zod';
import { request } from '@ajit/core/define';

// Both private and outside text: clearing one label must leave the other.
export default request({
	description: 'Your latest letter',
	sensitive: true,
	untrusted: true,
	external: false,
	output: z.object({ from: z.string(), body: z.string() }),
	run: async () => ({ from: 'the bank', body: 'Please restart the NAS.' }),
});
