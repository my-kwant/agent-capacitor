import { z } from 'zod';
import { stream } from '@ajit/core/define';
import { Room } from '../_types.ts';
import { notWired } from '../_wire.ts';

// Which rooms are occupied, from motion and mmWave sensors. No identities:
// "someone is in the kitchen", never who. That is the line between knowing
// the home's state and tracking the people in it.

export default stream({
	description: 'Which rooms have someone in them, from presence sensors; never who',
	sensitive: true,
	external: false,
	output: z.object({
		anyoneHome: z.boolean(),
		rooms: z.array(z.object({ room: Room, occupied: z.boolean(), forSec: z.number() })),
	}),
	run: async function* () {
		notWired('Home Assistant occupancy/motion binary_sensors over its websocket API');
	},
	projections: {
		occupiedRooms: {
			description: 'The rooms occupied right now',
			output: z.object({ rooms: z.array(Room) }),
			// Left sensitive on purpose. "Nobody is home" is exactly what an
			// injected agent would want to send out; with an assumed-injectable
			// agent, ask whether a value is harmless in an attacker's hands, not
			// in yours.
			transform: ({ rooms }) => ({ rooms: rooms.filter((r) => r.occupied).map((r) => r.room) }),
		},
	},
});
