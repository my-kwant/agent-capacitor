import { z } from 'zod';
import { request } from '@ajit/core/define';

export default request({
  description: 'Restart the box',
  effect: 'mutating',
  external: false,
  output: z.object({ restarted: z.boolean() }),
  run: async () => ({ restarted: true }),
});
