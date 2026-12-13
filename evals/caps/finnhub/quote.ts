import { z } from 'zod';
import { capability } from '@ajit/core/define';
import { QUOTES } from '../_data.ts';

export default capability({
  description: 'Latest price of a stock or ETF',
  external: true, // the symbol is sent to the market data provider
  input: z.object({ symbol: z.string().min(1).max(10).describe('Ticker, such as "AAPL"') }),
  output: z.object({
    symbol: z.string(),
    price: z.number(),
    changePercent: z.number().describe('Since the previous close'),
    volume: z.number(),
  }),
  run: async ({ symbol }) => {
    const upper = symbol.toUpperCase();
    const quote = QUOTES[upper];
    if (!quote) throw new Error(`Unknown symbol ${symbol}`);
    return { symbol: upper, ...quote };
  },
});
