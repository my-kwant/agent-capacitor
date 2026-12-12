import { z } from 'zod';
import { request } from '@ajit/core/define';
import { mock } from '../_mock.ts';

export default request({
  description: 'Shared folders on the NAS and how full each is',
  sensitive: true,
  external: false,
  output: z.object({
    shares: z.array(z.object({ name: z.string(), usedGB: z.number(), quotaGB: z.number() })),
  }),
  run: async (_input, { signal }) => {
    await mock.pause(signal, [100, 300]);
    return {
      shares: [
        { name: 'photos', usedGB: 812, quotaGB: 1000 },
        { name: 'backups', usedGB: 1930, quotaGB: 2000 },
        { name: 'media', usedGB: 2410, quotaGB: 4000 },
        { name: 'documents', usedGB: 38, quotaGB: 200 },
      ],
    };
  },
});
