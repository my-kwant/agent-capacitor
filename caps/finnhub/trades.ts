import { stream } from '@ajit/core/define';
import { z } from 'zod';

export default stream({
  description: 'Stream real-time trades for a list of symbols',
  external: true, // the symbols are sent to the market data provider
  input: z.object({
    symbols: z.array(z.string().min(1).max(25).describe('Tickers, such as "AAPL"'))
  }),
  output: z.object({
    data: z.array(
      z.object({
        symbol: z.string(),
        lastPrice: z.number(),
        unixTimestampMs: z.number(),
        volume: z.number(),
      })
    ),
    type: z.literal('trade'),
  }),
  run: async function* ({ symbols }, { signal }) {
    const key = process.env.FINNHUB_API_KEY;
    if (!key) throw new Error('FINNHUB_API_KEY is not set');

    const url = 'wss://ws.finnhub.io';
    const ws = new WebSocket(`${url}?token=${key}`);
    ws.addEventListener('open', () => {
      console.log('Connected to Finnhub WebSocket');
      for (const symbol of symbols) {
        console.log(`Subscribing to ${symbol}`);
        ws.send(JSON.stringify({ type: 'subscribe', symbol }));
      }
    });

    const queue: any[] = [];
    let resolveQueue: ((value: any) => void) | null = null;

    ws.addEventListener('message', (event) => {
      console.log('Received message from Finnhub WebSocket:', event);

      const parsed = JSON.parse(event.data);
      if (parsed.type === 'trade') {
        queue.push({
          ...parsed,
          data: parsed.data.map((t: { p: number, s: string, t: number, v: number }) => ({
            symbol: t.s,
            lastPrice: t.p,
            unixTimestampMs: t.t,
            volume: t.v,
          }))
        });
        if (resolveQueue) {
          resolveQueue(queue.shift());
          resolveQueue = null;
        }
      }
    });


    while (!signal.aborted) {
      if (queue.length > 0) {
        yield queue.shift();
      } else {
        await new Promise((resolve) => {
          resolveQueue = resolve;
        });
      }
    }

    return () => {
      ws.send(JSON.stringify({ type: 'unsubscribe', symbol: symbols }));
    };
  }
})
