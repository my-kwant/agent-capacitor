import { z } from 'zod';
import { request } from '@ajit/core/define'
const ENDPOINT = 'https://api.search.brave.com/res/v1/llm/context';

const Response = z.object({
  grounding: z.object({
    generic: z.array(z.object({
      url: z.string(),
      title: z.string(),
      snippets: z.array(z.string())
    }))
  }),
});

export default request({
  description: 'Search LLM-Context focused news',
  external: true, // the query is sent to Brave
  input: z.object({
    query: z.string().min(1).max(400),
    count: z.number().int().min(1).max(50).default(10),
  }),
  output: Response,
  run: async ({ query, count }, { signal }) => {
    const key = process.env.BRAVE_SEARCH_API_KEY;
    if (!key) throw new Error('BRAVE_SEARCH_API_KEY is not set');

    const response = await fetch(ENDPOINT, {
      headers: {
        Accept: 'application/json',
        'Accept-Encoding': 'gzip',
        'X-Subscription-Token': key,
        'Content-Type': 'application/json',
      },
      method: 'POST',
      body: JSON.stringify({
        q: query,
        count
      }),
      signal
    });
    if (!response.ok) throw new Error(`Brave Search responded with ${response.status}`);
    return Response.parse(await response.json());
  },
});
