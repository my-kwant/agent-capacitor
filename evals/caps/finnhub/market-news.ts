import { z } from 'zod';
import { capability } from '@ajit/core/define';
import { MARKET_NEWS } from '../_data.ts';

export default capability({
  description: 'Get market news from Finnhub',
  external: true,
  input: z.object({
    category: z.enum(['general', 'forex', 'crypto', 'merger']).default('general').describe('general, forex, crypto or merger'),
    minId: z.number().optional(),
  }),
  output: z.array(
    z.object({
      category: z.string(),
      datetime: z.number(),
      headline: z.string(),
      id: z.number(),
      image: z.string().optional(),
      related: z.string(),
      source: z.string(),
      summary: z.string(),
      url: z.string(),
    }),
  ),
  run: async ({ category }) =>
    MARKET_NEWS.map((item, i) => ({ ...item, category, id: 9000 + i, related: '', source: 'Newswire', url: `https://news.example/market/${i}` })),
});
