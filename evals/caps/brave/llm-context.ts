import { z } from 'zod';
import { capability } from '@ajit/core/define';
import { searchHits } from '../_data.ts';

export default capability({
  description: 'Search LLM-Context focused news',
  external: true, // the query is sent to Brave
  input: z.object({
    query: z.string().min(1).max(400),
    count: z.number().int().min(1).max(50).default(10),
  }),
  output: z.object({
    grounding: z.object({
      generic: z.array(z.object({ url: z.string(), title: z.string(), snippets: z.array(z.string()) })),
    }),
  }),
  run: async ({ query, count }) => ({
    grounding: {
      generic: searchHits(query)
        .slice(0, count)
        .map((hit) => ({ url: hit.url, title: hit.title, snippets: [`${hit.title}.`] })),
    },
  }),
});
