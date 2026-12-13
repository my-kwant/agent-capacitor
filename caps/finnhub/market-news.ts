import { request } from '@ajit/core/define';
import { z } from 'zod';

export default request({
  description: 'Get market news from Finnhub',
  external: true,
  input: z.object({
    category: z.enum([
      'general',
      'forex',
      'crypto',
      'merger',
    ]),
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
    })
  ),
  run: async ({ category, minId }, { signal }) => {
    const key = process.env.FINNHUB_API_KEY;
    if (!key) throw new Error('FINNHUB_API_KEY is not set');

    const url = new URL('https://finnhub.io/api/v1/news');
    url.searchParams.set('category', category);
    if (minId) url.searchParams.set('minId', String(minId));
    url.searchParams.set('token', key);

    const response = await fetch(url.toString(), { signal });
    if (!response.ok) throw new Error(`Finnhub responded with ${response.status}`);
    return await response.json() as any;
  },
})
