import { z } from 'zod';
import { stream } from '@ajit/core/define';
import { Zone } from '../_types.ts';
import { notWired } from '../_wire.ts';

// The user's own phone, as a zone. Coordinates stay in Home Assistant; the
// agent gets "work", not a trail of points.

export default stream({
	description: "Which zone the user's phone is in (home, work, gym, away), and since when",
	sensitive: true,
	external: false,
	output: z.object({
		zone: Zone,
		sinceMin: z.number().describe('Minutes in this zone'),
	}),
	run: async function* () {
		notWired("Home Assistant companion app's device_tracker, mapped to zones");
	},
});
