import { z } from 'zod';
import { request } from '@ajit/core/define';
import { mock } from '../_mock.ts';

export default request({
  description: 'Restart the NAS',
  effect: 'mutating',
  external: false,
  output: z.object({ restarted: z.boolean() }),
  run: async (_input, { signal }) => {
    await mock.pause(signal, [800, 1500]);
    return { restarted: true };
  },
});
