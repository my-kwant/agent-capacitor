import { z } from 'zod';
import { stream } from '@ajit/core/define';

/** Says it gives many, yet run returns a promise: the run says why it fails. */
export default stream({
	description: 'A capability whose gives does not match its run',
	external: false,
	output: z.object({ ok: z.boolean() }),
	run: (async () => ({ ok: true })) as never,
});
