import { z } from 'zod';
import { capability } from '@ajit/core/define';
import { MOVERS } from '../_data.ts';

export default capability({
  description: "Today's biggest movers in the US market",
  external: false,
  input: z.object({ count: z.number().int().min(1).max(12).default(6) }),
  output: z.object({
    movers: z.array(z.object({ symbol: z.string(), changePercent: z.number(), price: z.number() })),
  }),
  run: async ({ count }) => ({ movers: MOVERS.slice(0, count) }),
});
