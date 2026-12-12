import { z } from 'zod';
import { stream } from '@ajit/core/define';
import { mock } from '../_mock.ts';

const cpu = mock.walk(35, { chance: 0.4, step: 6, min: 0, max: 100 });
const memory = mock.walk(62, { chance: 0.3, step: 3, min: 0, max: 100 });
const temp = mock.walk(41, { chance: 0.3, step: 1, min: 30, max: 70 });

export default stream({
  description: 'Live load and temperature of the NAS',
  sensitive: true,
  external: false,
  output: z.object({
    cpuPercent: z.number(),
    memoryPercent: z.number(),
    tempC: z.number().describe('CPU temperature'),
  }),
  run: async function* (_input, { signal }) {
    yield* mock.stream(signal, () => ({
      cpuPercent: Math.round(cpu()),
      memoryPercent: Math.round(memory()),
      tempC: Math.round(temp()),
    }), [800, 1500]);
  },
});
