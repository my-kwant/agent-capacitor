import { z } from 'zod';
import { request } from '@ajit/core/define';
import { mock } from '../_mock.ts';

const SYMBOLS = ['NVDA', 'AAPL', 'MSFT', 'TSLA', 'AMD', 'META', 'AMZN', 'GOOGL', 'SMCI', 'PLTR', 'XOM', 'JPM'];

export default request({
  description: "Today's biggest movers in the US market",
  external: false,
  input: z.object({ count: z.number().int().min(1).max(12).default(6) }),
  output: z.object({
    movers: z.array(z.object({ symbol: z.string(), changePercent: z.number(), price: z.number() })),
  }),
  run: async ({ count }, { signal }) => {
    await mock.pause(signal, [100, 300]);
    const movers = [...SYMBOLS]
      .sort(() => Math.random() - 0.5)
      .slice(0, count)
      .map((symbol) => ({
        symbol,
        changePercent: Math.round(mock.number(-9, 9) * 100) / 100,
        price: Math.round(mock.number(20, 900) * 100) / 100,
      }))
      .sort((a, b) => Math.abs(b.changePercent) - Math.abs(a.changePercent));
    return { movers };
  },
});
