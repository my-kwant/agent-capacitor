import type { OutputOf } from 'a-jit';
import type Source from "./news-dashboard.ts";
type Value = OutputOf<typeof Source>;
declare global {
  /** What every view receives. */
  type ViewProps = {
    /** Every value so far, oldest first (the last 200). */
    values: Value[];
    /** The latest value; undefined until the first arrives. */
    latest: Value | undefined;
    status: 'loading' | 'open' | 'done' | 'error';
    error?: string;
  };
}
export {};
