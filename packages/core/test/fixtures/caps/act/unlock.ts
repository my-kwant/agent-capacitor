import { z } from 'zod';
import { request } from '@ajit/core/define';

// A change whose every use the user should see: it asks even where policy allows changes.
export default request({
	description: 'Unlock the front door',
	effect: 'mutating',
	approval: 'always',
	external: false,
	output: z.object({ unlocked: z.boolean() }),
	run: async () => ({ unlocked: true }),
});
