import { z } from 'zod';
import { capability } from '@ajit/core/define';
import { FIXTURE_START_MS, QUOTES, pause, tradePrice } from '../_data.ts';

export default capability({
  description: 'Stream real-time trades for a list of symbols',
  external: true, // the symbols are sent to the market data provider
  input: z.object({
    symbols: z.array(z.string().min(1).max(25).describe('Tickers, such as "AAPL"')),
  }),
  output: z.object({
    data: z.array(
      z.object({
        symbol: z.string(),
        lastPrice: z.number(),
        unixTimestampMs: z.number(),
        volume: z.number(),
      }),
    ),
    type: z.literal('trade'),
  }),
  run: async function* ({ symbols }, { signal }) {
    const known = symbols.map((s) => s.toUpperCase()).filter((s) => QUOTES[s]);
    for (let i = 0; await pause(i === 0 ? 0 : 1000, signal); i++) {
      yield {
        type: 'trade' as const,
        data: known.map((symbol) => ({ symbol, lastPrice: tradePrice(symbol, i), unixTimestampMs: FIXTURE_START_MS + i * 1000, volume: 100 })),
      };
    }
  },
});
