// Shared nouns. The loader skips files starting with "_", so these are not
// capabilities; capabilities import them. When two capabilities use the same
// schema for a place, a room or a time range, a program can pass one's output
// to the other's input without converting anything, and the typecheck proves
// it fits. Combinations come from these shared nouns more than from new verbs.

import { z } from 'zod';

/**
 * A point on the map. Weather, geocoding and calendar locations all speak
 * this. The field names match weather/hourly's input, so a program can write
 * weatherHourly({ ...place, hours: 6 }).
 */
export const Place = z.object({
	name: z.string().describe('Ready to display, such as "Blue Bottle, Market St"'),
	latitude: z.number().min(-90).max(90),
	longitude: z.number().min(-180).max(180),
});

/** A room or area of the home, as named in Home Assistant. Edit to match your own. */
export const Room = z.enum(['living_room', 'kitchen', 'office', 'bedroom', 'hallway', 'garage', 'front_door', 'backyard']);

/** Where the user is, at the grain of zones you define, never coordinates. */
export const Zone = z.enum(['home', 'work', 'gym', 'away']);

/** A span of time. ISO 8601 strings, so they print and compare plainly. */
export const TimeRange = z.object({
	from: z.string().datetime({ offset: true }),
	to: z.string().datetime({ offset: true }),
});

/** A moment something happened. */
export const At = z.string().datetime({ offset: true });

/** Doors with smart locks. Edit to match your own. */
export const Door = z.enum(['front', 'back', 'garage']);

/** The cameras you have. Edit to match your own. */
export const Camera = z.enum(['front_door', 'driveway', 'backyard', 'garage']);

/**
 * An opaque handle on a stored camera frame. Detections carry one; a view (or
 * a notification) turns it into a picture with camera/snapshot. An agent can
 * pass it on without ever seeing the image.
 */
export const SnapshotRef = z.string().describe('Opaque id of a stored frame; give it to camera/snapshot or notify/send');
