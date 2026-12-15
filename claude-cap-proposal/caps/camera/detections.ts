import { z } from 'zod';
import { stream } from '@ajit/core/define';
import { At, Camera, SnapshotRef } from '../_types.ts';
import { notWired } from '../_wire.ts';

// Object detection events, not video. There is deliberately no face or
// identity field: recognising who someone is turns a doorbell into
// surveillance of everyone who walks past, none of whom agreed to it.

const Label = z.enum(['person', 'car', 'package', 'animal']);

export default stream({
	description: 'Things the cameras detect as they happen: people, cars, packages, animals',
	sensitive: true,
	external: false,
	input: z.object({
		cameras: z.array(Camera).optional().describe('All cameras when omitted'),
		labels: z.array(Label).optional().describe('All labels when omitted'),
		minConfidence: z.number().min(0).max(1).default(0.7),
	}),
	output: z.object({
		camera: Camera,
		label: Label,
		confidence: z.number(),
		inZone: z.string().optional().describe('A zone drawn on the camera, such as "porch"'),
		at: At.describe('When it was seen'),
		snapshot: SnapshotRef,
	}),
	run: async function* () {
		notWired("Frigate's MQTT events topic (frigate/events), filtered by camera, label and score");
	},
	projections: {
		seen: {
			description: 'What was seen, where and when, without the picture',
			output: z.object({ camera: Camera, label: Label, inZone: z.string().optional(), at: At }),
			// Readable, so a woken agent can act on "a person at the front
			// door". Tighten to sensitive if your cameras see more than your
			// own property.
			sensitive: false,
			transform: ({ camera, label, inZone, at }) => ({ camera, label, inZone, at }),
		},
	},
});
