import { z } from 'zod';
import { stream } from '@ajit/core/define';
import { At, Room } from '../_types.ts';
import { notWired } from '../_wire.ts';

// Sounds by kind, never words. The classifier runs where the microphone is
// and only these labels leave it: no audio, no transcript, no field that
// could carry speech. The definition is the privacy boundary, so it can't be
// crossed by a program, a view or an injected instruction.

const Sound = z.enum(['doorbell', 'knock', 'smoke_alarm', 'co_alarm', 'glass_break', 'dog_bark', 'water_running']);

export default stream({
	description: 'Household sounds as they are heard: doorbell, alarms, glass breaking and the like; never speech',
	external: false,
	input: z.object({ sounds: z.array(Sound).optional().describe('All kinds when omitted') }),
	output: z.object({
		sound: Sound,
		confidence: z.number(),
		room: Room,
		at: At,
	}),
	run: async function* () {
		notWired('an on-device audio classifier (e.g. YAMNet) mapped to these labels');
	},
});
