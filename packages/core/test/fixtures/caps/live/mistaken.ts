import { z } from 'zod';
import { capability } from '@ajit/core/define';

/** Says it gives many, yet run returns a promise: the run says why it fails. */
export default capability({
  description: 'A capability whose gives does not match its run',
  external: false,
  output: z.object({ ok: z.boolean() }),
  gives: 'many',
  run: (async () => ({ ok: true })) as never,
});
