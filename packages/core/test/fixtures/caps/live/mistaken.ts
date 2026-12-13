import { z } from 'zod';
import { capability } from '@ajit/core/define';

/** Not async, yet returns a promise: the loader takes it for many values, and the run says why it isn't. */
export default capability({
  description: 'A plain function returning a promise',
  external: false,
  output: z.object({ ok: z.boolean() }),
  run: () => Promise.resolve({ ok: true }),
});
