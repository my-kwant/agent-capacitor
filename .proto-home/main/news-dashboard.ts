import { stream, call } from 'a-jit';
import { z } from 'zod';
import braveNews from 'caps/brave/news';

const Article = z.object({
  url: z.string(),
  title: z.string(),
  snippets: z.array(z.string()),
});

const Result = z.object({
  politics: z.array(Article),
  technology: z.array(Article),
  science: z.array(Article),
});

export default stream({
  output: Result,
  run: async function* () {
    const [politics, technology, science] = await Promise.all([
      call(braveNews, { query: 'latest politics news' }),
      call(braveNews, { query: 'latest technology news' }),
      call(braveNews, { query: 'latest science news' }),
    ]);
    yield {
      politics: politics.grounding.generic,
      technology: technology.grounding.generic,
      science: science.grounding.generic,
    };
  },
});