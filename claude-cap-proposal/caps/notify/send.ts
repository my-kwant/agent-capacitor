import { z } from 'zod';
import { request } from '@ajit/core/define';
import { SnapshotRef } from '../_types.ts';
import { notWired } from '../_wire.ts';

export default request({
	description: "Send a notification to the user's phone and desktop",
	external: false, // a self-hosted ntfy on the LAN; set true if it goes through a public server
	input: z.object({
		title: z.string().max(80),
		body: z.string().max(500),
		urgency: z.enum(['low', 'normal', 'high']).default('normal'),
		snapshot: SnapshotRef.optional().describe('A camera frame to attach; the agent never sees it'),
	}),
	output: z.object({ delivered: z.boolean() }),
	run: async () => notWired('ntfy publish (with the snapshot fetched host-side and attached)'),
});
