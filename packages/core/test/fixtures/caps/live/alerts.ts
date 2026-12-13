import { z } from 'zod';
import { event } from '@ajit/core/define';

const open = ((globalThis as { __alertsOpen?: { count: number } }).__alertsOpen ??= { count: 0 });

/** Written the old way: emits until stopped, then tears down. */
export default event({
  description: 'Alerts every 10 ms, emitted',
  external: false,
  output: z.object({ level: z.enum(['info', 'warn']) }),
  run: async (_input, { emit }) => {
    open.count++;
    let n = 0;
    const timer = setInterval(() => emit({ level: n++ % 2 === 0 ? 'info' : 'warn' }), 10);
    return () => {
      clearInterval(timer);
      open.count--;
    };
  },
});
