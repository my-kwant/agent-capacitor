import { z } from 'zod';
import { capability } from '@ajit/core/define';

export default capability({
  description: 'Restart the box',
  effect: 'mutating',
  external: false,
  output: z.object({ restarted: z.boolean() }),
  run: async () => ({ restarted: true }),
});
