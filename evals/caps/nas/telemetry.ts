import { z } from 'zod';
import { capability } from '@ajit/core/define';
import { nasReading, pause } from '../_data.ts';

export default capability({
  description: 'Live load and temperature of the NAS',
  sensitive: true,
  external: false,
  output: z.object({
    cpuPercent: z.number(),
    memoryPercent: z.number(),
    tempC: z.number().describe('CPU temperature'),
  }),
  run: async function* (_input, { signal }) {
    for (let i = 0; await pause(i === 0 ? 0 : 1000, signal); i++) yield nasReading(i);
  },
});
