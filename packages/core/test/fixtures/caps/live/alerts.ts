import { EventEmitter, on } from 'node:events';
import { z } from 'zod';
import { capability } from '@ajit/core/define';

/** Open runs, so a test can see the cleanup happen. */
const open = ((globalThis as { __alertsOpen?: { count: number } }).__alertsOpen ??= { count: 0 });

/** An event emitter read with on(), which ends when the run's signal aborts. */
export default capability({
  description: 'Alerts every 10 ms, from an event emitter',
  external: false,
  output: z.object({ level: z.enum(['info', 'warn']) }),
  run: async function* (_, { signal }) {
    open.count++;
    const alerts = new EventEmitter();
    let n = 0;
    const timer = setInterval(() => alerts.emit('alert', { level: n++ % 2 === 0 ? 'info' : 'warn' }), 10);
    try {
      for await (const [alert] of on(alerts, 'alert', { signal })) {
        yield alert;
      }
    } finally {
      clearInterval(timer);
      open.count--;
    }
  },
});
