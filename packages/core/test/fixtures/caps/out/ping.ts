import { z } from 'zod';
import { request } from '@ajit/core/define';

// Leaves the network but takes no input: whether it is called at all can carry a bit (finding 5).
export default request({
	description: 'Ping an outside server',
	output: z.object({ ok: z.boolean() }),
	run: async () => ({ ok: true }),
});
