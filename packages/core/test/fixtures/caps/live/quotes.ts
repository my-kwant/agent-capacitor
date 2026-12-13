import { setTimeout as wait } from 'node:timers/promises';
import { z } from 'zod';
import { capability } from '@ajit/core/define';

/** Open runs, so a test can see the cleanup happen. */
const open = ((globalThis as { __quotesOpen?: { count: number } }).__quotesOpen ??= { count: 0 });

/** Polls with a wait that the signal cuts short: the abort ends it at once. */
export default capability({
  description: 'Prices every 10 ms, polled',
  external: false,
  output: z.object({ price: z.number() }),
  run: async function* (_, { signal }) {
    open.count++;
    try {
      for (let price = 100; ; price++) {
        yield { price };
        await wait(10, undefined, { signal });
      }
    } finally {
      open.count--;
    }
  },
});
