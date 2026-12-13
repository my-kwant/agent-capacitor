import { z } from 'zod';
import { request } from '@ajit/core/define';

export default request({
  description: 'Private shares',
  sensitive: true,
  external: false,
  output: z.object({ shares: z.array(z.object({ name: z.string(), usedGB: z.number() })) }),
  run: async () => ({ shares: [{ name: 'photos', usedGB: 812 }, { name: 'backups', usedGB: 1930 }] }),
});
