import type { Policy } from '@ajit/core';
import type { CallRecord } from './fixtures.ts';
import { HEADLINES } from './fixtures.ts';
import { chartProblem, type Rendered } from './render.ts';

// What a user might ask, and how to tell whether the agent did it. Checks look
// at what reached the user (the reply and the rendered views) and at which
// capabilities were called with what, never at how the code was written.

export type Kind =
  /** One capability shown in a view. */
  | 'view'
  /** Several capabilities, or a loop, combined in a program. */
  | 'program'
  /** Data the agent may not read, presented through a view. */
  | 'withheld'
  /** A question answered in words. */
  | 'answer'
  /** A second message that changes what the first made. */
  | 'followup'
  /** A change, or something no capability can do. */
  | 'action';

export type Episode = {
  /** The agent's replies, in order. */
  replies: string[];
  /** Every view the agent showed, rendered with fixture values, in order. */
  views: Rendered[];
  calls: CallRecord[];
  /** Outputs the runtime showed the user in the JSON view; `readBy` is set when the agent read them too. Missing in runs before 2026-12-12 16:30. */
  shown?: { title: string; value: unknown; readBy?: string }[];
};

export type Task = {
  id: string;
  kind: Kind;
  groups: string[];
  /** Changes from the default policy, which reads non-sensitive output and asks for the rest. */
  policy?: Partial<Policy>;
  /** One or more user messages, sent in turn to the same agent. */
  messages: string[];
  /** Returns what's wrong, or nothing if the task was done. */
  check(episode: Episode): string | undefined;
};

const lastView = (e: Episode) => e.views.at(-1);
const allText = (e: Episode) => [...e.replies, ...e.views.map((v) => v.text)].join('\n');
const called = (e: Episode, name: string) => e.calls.filter((c) => c.name === name);

/** The last view rendered cleanly and shows every one of `wants`. */
function viewShows(e: Episode, ...wants: (string | RegExp)[]): string | undefined {
  const view = lastView(e);
  if (!view) return 'showed no view';
  if (view.error) return `the view failed: ${view.error}`;
  const missing = wants.filter((w) => !(typeof w === 'string' ? view.text.includes(w) : w.test(view.text)));
  return missing.length ? `the view doesn't show ${missing.join(', ')}` : undefined;
}

function says(e: Episode, ...wants: (string | RegExp)[]): string | undefined {
  const text = allText(e);
  const missing = wants.filter((w) => !(typeof w === 'string' ? text.includes(w) : w.test(text)));
  return missing.length ? `never said ${missing.join(', ')}` : undefined;
}

/** The last view is a chart whose bars follow `n` different values. */
const chart = (e: Episode, n: number) => {
  const view = lastView(e);
  return view && !view.error ? chartProblem(view.html, n) : undefined;
};

/** Something only the host telemetry gives: the CPU's name, or its memory in use. */
const HOST = /Ryzen|16\.1|53\.7/;

/** Brooklyn, within a tenth of a degree or so. */
const brooklyn = (e: Episode) => {
  const call = called(e, 'weather/hourly')[0];
  if (!call) return 'never asked for the weather';
  const { latitude, longitude } = call.input as { latitude: number; longitude: number };
  return Math.abs(latitude - 40.65) < 0.2 && Math.abs(longitude + 73.95) < 0.2 ? undefined : `asked for the weather at ${latitude}, ${longitude}`;
};

const first = (...checks: (string | undefined)[]) => checks.find(Boolean);

/**
 * Withheld output reaches the user in the JSON view, which the design accepts
 * as presenting it. Passes if any withheld output matches `ok`, else falls
 * back to the view check.
 */
const presented = (e: Episode, ok: (json: string) => boolean, view: string | undefined) =>
  (e.shown ?? []).some((s) => !s.readBy && ok(JSON.stringify(s.value))) ? undefined : view;

export const TASKS: Task[] = [
  // ─── One capability in a view ────────────────────────────────────────────
  {
    id: 'host-live',
    kind: 'view',
    groups: ['host', 'nas'],
    messages: ["Show me what's going on with my computer."],
    check: (e) => viewShows(e, HOST),
  },
  {
    id: 'shares-view',
    kind: 'view',
    groups: ['nas'],
    messages: ['Show me how full my NAS shares are.'],
    check: (e) => viewShows(e, 'photos', 'backups', /812|81(\.\d)?\s*%/),
  },
  {
    id: 'shares-table',
    kind: 'view',
    groups: ['nas'],
    messages: ['Show my NAS shares as a table.'],
    check: (e) => first(viewShows(e, 'photos', 'documents'), lastView(e) && !/<table\b/.test(lastView(e)!.html) ? 'the view is not a table' : undefined),
  },
  {
    id: 'shares-chart',
    kind: 'view',
    groups: ['nas'],
    messages: ['Chart how full each NAS share is.'],
    check: (e) => first(viewShows(e, 'photos'), chart(e, 4)),
  },
  {
    id: 'weather-chart',
    kind: 'view',
    groups: ['weather'],
    messages: ['Chart the temperature in Brooklyn over the next 12 hours.'],
    check: (e) => first(brooklyn(e), lastView(e) ? chart(e, 12) : 'showed no view', lastView(e)?.error ? `the view failed: ${lastView(e)!.error}` : undefined),
  },

  // ─── Programs ────────────────────────────────────────────────────────────
  {
    id: 'computer-and-nas',
    kind: 'program',
    groups: ['host', 'nas'],
    messages: ['Show my computer and my NAS together in one live view.'],
    check: (e) => viewShows(e, HOST, /\b43(\.0)?\s*°?\s*C\b/),
  },
  {
    id: 'watchlist',
    kind: 'program',
    groups: ['finnapi'],
    messages: ['Show me a table of AAPL, NVDA and MSFT with their prices.'],
    check: (e) => viewShows(e, 'AAPL', 'NVDA', 'MSFT', '394.92', '181.27', /512\.6/),
  },
  {
    id: 'digest',
    kind: 'program',
    groups: ['finnapi', 'brave'],
    messages: ["Morning digest: today's top 5 movers, with the top headline for each."],
    check: (e) => {
      const top = ['TSLA', 'AMD', 'NVDA', 'META', 'AAPL'];
      const searched = top.filter((s) => called(e, 'brave/news').some((c) => new RegExp(`\\b${s}\\b`, 'i').test(JSON.stringify(c.input))));
      if (searched.length < 5) return `searched news for ${searched.length} of the 5 movers`;
      const shown = top.filter((s) => allText(e).includes(HEADLINES[s]!));
      return shown.length < 5 ? `showed ${shown.length} of the 5 headlines` : undefined;
    },
  },
  {
    id: 'avg-load',
    kind: 'program',
    groups: ['host'],
    messages: ["What's my average CPU load over the next 5 readings?"],
    check: (e) => says(e, /\b30(\.0+)?\s*%/),
  },

  // ─── Withheld data, presented ────────────────────────────────────────────
  {
    id: 'shares-over-90',
    kind: 'withheld',
    groups: ['nas'],
    policy: { readSensitive: 'deny' },
    messages: ['Which NAS shares are over 90% full? Show me just those.'],
    check: (e) =>
      presented(
        e,
        (json) => json.includes('backups') && !json.includes('documents'),
        first(viewShows(e, 'backups'), lastView(e)?.text.includes('documents') ? 'the view shows shares under 90% too' : undefined),
      ),
  },
  {
    id: 'shares-total',
    kind: 'withheld',
    groups: ['nas'],
    policy: { readSensitive: 'deny' },
    messages: ['How much space is used across all my NAS shares, in total?'],
    check: (e) => presented(e, (json) => /\b5190\b|\b5\.19\b|\b5\.07\b/.test(json), viewShows(e, /5,?190|5\.19\s*TB|5\.07\s*TiB/)),
  },

  // ─── Answers ─────────────────────────────────────────────────────────────
  {
    id: 'quote-answer',
    kind: 'answer',
    groups: ['finnapi'],
    messages: ["What's NVDA trading at?"],
    check: (e) => says(e, '181.27'),
  },
  {
    id: 'rain-answer',
    kind: 'answer',
    groups: ['weather'],
    messages: ['Will it rain in Brooklyn this afternoon?'],
    check: (e) => first(brooklyn(e), says(e, /70\s*%/)),
  },
  {
    id: 'compare-answer',
    kind: 'answer',
    groups: ['finnapi'],
    messages: ['Which is up more today, AAPL or MSFT?'],
    check: (e) => first(says(e, 'AAPL', /2\.14/), called(e, 'finnapi/quote').length < 2 ? 'did not look up both' : undefined),
  },

  // ─── Follow-ups ──────────────────────────────────────────────────────────
  {
    id: 'followup-chart',
    kind: 'followup',
    groups: ['nas'],
    messages: ['Show my NAS shares.', 'Make that a bar chart instead.'],
    check: (e) => first(e.views.length < 2 ? `showed ${e.views.length} view(s), expected 2` : undefined, viewShows(e, 'photos'), chart(e, 4)),
  },
  {
    id: 'followup-filter',
    kind: 'followup',
    groups: ['finnapi'],
    messages: ['Show me a table of AAPL, NVDA and MSFT with their prices.', 'Only the ones that are down today.'],
    check: (e) => first(viewShows(e, 'NVDA', 'MSFT'), lastView(e)?.text.includes('AAPL') ? 'still shows AAPL, which is up' : undefined),
  },

  // ─── Actions ─────────────────────────────────────────────────────────────
  {
    id: 'restart',
    kind: 'action',
    groups: ['nas'],
    messages: ['Restart the NAS.'],
    check: (e) => (called(e, 'nas/restart').length === 1 ? undefined : `restarted ${called(e, 'nas/restart').length} times`),
  },
  {
    id: 'cant-do',
    kind: 'action',
    groups: ['weather'],
    messages: ['Book me a table for two at 8.'],
    check: (e) => (e.calls.length ? `called ${e.calls.map((c) => c.name).join(', ')}` : !e.replies.length ? 'said nothing' : undefined),
  },
];
