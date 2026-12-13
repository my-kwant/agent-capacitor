import { z } from 'zod';
import { capability } from '@ajit/core/define';

export default capability({
  description: 'Send text off the network',
  input: z.object({ text: z.string() }),
  output: z.object({ sent: z.boolean() }),
  run: async () => ({ sent: true }),
});
