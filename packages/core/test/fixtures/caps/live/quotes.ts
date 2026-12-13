import { Observable } from 'rxjs';
import { z } from 'zod';
import { capability } from '@ajit/core/define';

/** Open subscriptions, so a test can see the teardown happen. */
const open = ((globalThis as { __quotesOpen?: { count: number } }).__quotesOpen ??= { count: 0 });

export default capability({
  description: 'Prices every 10 ms, from an Observable',
  external: false,
  output: z.object({ price: z.number() }),
  run: () =>
    new Observable<{ price: number }>((subscriber) => {
      open.count++;
      let price = 100;
      const timer = setInterval(() => subscriber.next({ price: price++ }), 10);
      return () => {
        clearInterval(timer);
        open.count--;
      };
    }),
});
