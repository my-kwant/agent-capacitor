import { z } from 'zod';
import { capability } from '@ajit/core/define';
import { HOURS } from '../_data.ts';

const Hour = z.object({
  time: z.string().describe("Start of the hour in the location's local time, ISO 8601 with UTC offset"),
  temperatureC: z.number().nullable(),
  humidityPercent: z.number().nullable(),
  windKmh: z.number().nullable(),
  rainChancePercent: z.number().nullable(),
});

export default capability({
  description: 'Hourly weather forecast for a location. hours[0] is the current hour and the rest are upcoming. Never includes past hours.',
  effect: 'none',
  external: true,
  input: z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    hours: z.number().int().min(1).max(48).default(12).describe('How many hours to return'),
  }),
  output: z.object({ hours: z.array(Hour) }),
  run: async ({ hours }) => ({ hours: HOURS.slice(0, hours) }),
});
