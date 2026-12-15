import { z } from 'zod';
import { request } from '@ajit/core/define';
import { SnapshotRef } from '../_types.ts';
import { notWired } from '../_wire.ts';

// For views and notifications. The view iframe's CSP already allows
// img-src data:, so a view can show the frame the agent never sees.

export default request({
	description: 'The picture behind a detection, as a data URL for a view to show',
	sensitive: true,
	external: false,
	input: z.object({ snapshot: SnapshotRef }),
	output: z.object({
		dataUrl: z.string().describe('data:image/jpeg;base64,… ready for <img src>'),
		width: z.number(),
		height: z.number(),
	}),
	run: async () => notWired("Frigate's /api/events/<id>/snapshot.jpg"),
});
