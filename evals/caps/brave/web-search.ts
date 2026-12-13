import { z } from 'zod';
import { capability } from '@ajit/core/define';
import { searchHits } from '../_data.ts';

export default capability({
  description: 'Dedicated news search to find articles',
  external: true,
  input: z.object({
    query: z.string(),
    count: z.number().min(1).max(50).optional(),
    offset: z.number().min(0).max(9).optional(),
    freshness: z.enum(['day', 'week', 'month', 'year']).optional(),
    extra_snippets: z.boolean().optional(),
  }),
  output: z.object({
    type: z.literal('news'),
    query: z.object({ original: z.string() }),
    results: z.array(
      z.object({
        type: z.literal('news_result'),
        title: z.string(),
        url: z.string(),
        description: z.string().optional(),
        age: z.string().optional(),
        page_age: z.string().optional(),
        breaking: z.boolean().optional(),
        extra_snippets: z.array(z.string()).optional(),
      }),
    ),
  }),
  run: async ({ query, count }) => ({
    type: 'news' as const,
    query: { original: query },
    results: searchHits(query)
      .slice(0, count ?? 10)
      .map((hit) => ({ type: 'news_result' as const, title: hit.title, url: hit.url, description: `${hit.title}.`, age: '2 hours ago' })),
  }),
});
