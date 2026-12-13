import { z } from 'zod';
import { request } from '@ajit/core/define';
import { SHARES } from '../_data.ts';

export default request({
  description: 'Shared folders on the NAS and how full each is',
  sensitive: true,
  external: false,
  output: z.object({
    shares: z.array(z.object({ name: z.string(), usedGB: z.number(), quotaGB: z.number() })),
  }),
  run: async () => ({ shares: SHARES }),
});
