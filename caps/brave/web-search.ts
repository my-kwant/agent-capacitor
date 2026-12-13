import { z } from 'zod';
import { request } from '@ajit/core/define';

const ENDPOINT = 'https://api.search.brave.com/res/v1/news/search';

const map = {
  day: 'pd',
  week: 'pw',
  month: 'pm',
  year: 'py'
} as const;

export const Input = z.object({
  query: z.string(),
  count: z.number().min(1).max(50).optional(),
  offset: z.number().min(0).max(9).optional(),
  freshness: z.enum(['day', 'week', 'month', 'year']).optional(),
  extra_snippets: z.boolean().optional()
})

const Response = z.object({
  type: z.literal('news'),
  query: z.object({
    original: z.string(),
  }),
  results: z.array(
    z.object({
      type: z.literal('news_result'),
      title: z.string(),
      url: z.string(),
      description: z.string().optional(),
      age: z.string().optional(),
      page_age: z.string().optional(),
      breaking: z.boolean().optional(),
      extra_snippets: z.array(z.string()).optional()
    })
  )
})

export default request({
  description: 'Dedicated news search to find articles',
  external: true,
  input: Input,
  output: Response,
  run: async ({ query, count, offset, freshness, extra_snippets }, { signal }) => {
    const key = process.env.BRAVE_SEARCH_API_KEY;
    if (!key) throw new Error('BRAVE_SEARCH_API_KEY is not set');

    const res = await fetch(ENDPOINT, {
      headers: {
        Accept: 'application/json',
        'Accept-Encoding': 'gzip',
        'X-Subscription-Token': key,
        'Content-Type': 'application/json',
      },
      method: 'POST',
      body: JSON.stringify({
        q: query,
        count,
        offset,
        freshness: map[freshness ?? 'day'],
        extra_snippets
      }),
      signal
    })

    if (!res.ok) throw new Error(`Brave search responded with ${res.status}`);

    return Response.parse(await res.json());
  }
})
