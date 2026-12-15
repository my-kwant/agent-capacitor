import { z } from 'zod';
import { request } from '@ajit/core/define';
import { At, Place, TimeRange } from '../_types.ts';
import { notWired } from '../_wire.ts';

export default request({
	description: "Events on the user's calendar in a time range",
	sensitive: true,
	external: false, // a local CalDAV server; true if it's a hosted calendar
	input: TimeRange,
	output: z.object({
		events: z.array(
			z.object({
				title: z.string(),
				start: At,
				end: At,
				place: Place.optional().describe('Where, if the event has a location that resolved'),
				withOthers: z.boolean().describe('Whether anyone else is invited'),
			}),
		),
	}),
	run: async () => notWired('CalDAV REPORT over the range, locations resolved with geo/resolve'),
	projections: {
		busy: {
			description: 'Only when the user is busy, without titles or places',
			output: z.object({ busy: z.array(TimeRange) }),
			sensitive: false,
			transform: ({ events }) => ({ busy: events.map(({ start, end }) => ({ from: start, to: end })) }),
		},
		areas: {
			description: 'Roughly where events are (to about 10 km) and when, for weather and travel; no titles or exact places',
			output: z.object({
				areas: z.array(z.object({ latitude: z.number(), longitude: z.number(), from: At, to: At })),
			}),
			// Coarse enough to send to a weather service without asking each
			// time, which the exact place would (sensitive into external).
			sensitive: false,
			transform: ({ events }) => ({
				areas: events.flatMap(({ place, start, end }) =>
					place ? [{ latitude: Math.round(place.latitude * 10) / 10, longitude: Math.round(place.longitude * 10) / 10, from: start, to: end }] : [],
				),
			}),
		},
	},
});
