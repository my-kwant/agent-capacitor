import type z from 'zod';
import { Input } from './web-search.ts'

export default function mock(): z.infer<typeof Input> {
  return {
    query: 'latest technology news',
    count: 5,
    freshness: 'week',
    extra_snippets: true,
  };
}
