import type z from 'zod';
import news from './llm-context.ts';

type Data = z.infer<typeof news.input>;

export default function mock(): Data {
  return {
    query: 'latest technology news',
    count: 5,
  };
}
