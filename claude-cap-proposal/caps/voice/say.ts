import { z } from 'zod';
import { request } from '@ajit/core/define';
import { Room } from '../_types.ts';
import { notWired } from '../_wire.ts';

// Speech is heard by whoever is in the room, not just the user. a-jit has no
// "audible to others" label yet, so this borrows `external`: private data
// flowing into it then asks first, which is the behaviour you want.

export default request({
	description: 'Say something aloud through the speaker in a room',
	external: true, // heard by anyone present; see above
	input: z.object({
		text: z.string().max(400),
		room: Room.optional().describe('The office when omitted'),
	}),
	output: z.object({ spokenMs: z.number() }),
	run: async () => notWired('a local TTS (e.g. Piper) to the room speaker'),
});
