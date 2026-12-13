import { z } from 'zod';
import { capability } from '@ajit/core/define';
import { hostReading, pause } from '../_data.ts';

export default capability({
  description: 'Live CPU, memory and swap usage of the machine running A-JIT',
  external: false,
  input: z.object({
    pollIntervalMs: z.number().int().min(1000).max(60_000).default(2000),
  }),
  output: z.object({
    os: z.object({
      hostName: z.string(),
      name: z.string().describe('Such as "Ubuntu"'),
      kernel: z.string(),
      arch: z.string(),
    }),
    cpu: z.object({
      name: z.string().describe('Maker and product name, ready to display'),
      threads: z.number().describe('Logical cores'),
      loadPercent: z.number().describe('How busy the CPU is, 0 to 100'),
      clockGHz: z.number().describe('Current average clock speed'),
    }),
    memory: z.object({
      usedGiB: z.number().describe('In use by programs, excluding cache'),
      totalGiB: z.number(),
      usedPercent: z.number().describe('0 to 100'),
    }),
    swap: z.object({ usedGiB: z.number(), totalGiB: z.number() }),
  }),
  run: async function* ({ pollIntervalMs }, { signal }) {
    for (let i = 0; await pause(i === 0 ? 0 : pollIntervalMs, signal); i++) yield hostReading(i);
  },
});
