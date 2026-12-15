import { z } from 'zod';
import { request } from '@ajit/core/define';

// A second sensitive capability in the same group: a grant for the shares must not cover it (finding 1).
export default request({
	description: 'Your salary, before tax',
	sensitive: true,
	external: false,
	output: z.object({ yearlyUsd: z.number() }),
	run: async () => ({ yearlyUsd: 184_000 }),
});
