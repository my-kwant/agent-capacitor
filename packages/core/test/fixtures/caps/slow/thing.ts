import { z } from 'zod';
import { request } from '@ajit/core/define';

/** Ignores its abort signal on purpose. */
export default request({
  description: 'Slow and deaf',
  external: false,
  output: z.object({ ok: z.boolean() }),
  run: async () => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return { ok: true };
  },
});
