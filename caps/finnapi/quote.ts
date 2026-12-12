import { z } from 'zod';
import { request } from '@ajit/core/define';
import { mock } from '../_mock.ts';

export default request({
  description: 'Latest price of a stock or ETF',
  external: true, // the symbol is sent to the market data provider
  input: z.object({ symbol: z.string().min(1).max(10).describe('Ticker, such as "AAPL"') }),
  output: z.object({
    symbol: z.string(),
    price: z.number(),
    changePercent: z.number().describe('Since the previous close'),
    volume: z.number(),
  }),
  run: async ({ symbol }, { signal }) => {
    await mock.pause(signal, [100, 300]);
    return {
      symbol: symbol.toUpperCase(),
      price: Math.round(mock.number(20, 900) * 100) / 100,
      changePercent: Math.round(mock.number(-6, 6) * 100) / 100,
      volume: Math.round(mock.number(1e5, 5e7)),
    };
  },
});
