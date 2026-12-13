// Each question names what a good first reply does: the capabilities it runs
// directly (a capability listed twice must be run twice), and the capability a
// view should show. Questions whose second step needs the first's result only
// score the first step.

/**
 * One run a good reply makes: a capability, or any one of several that do the
 * same job. The first of several is the one every catalog includes; the rest
 * are accepted when the catalog happens to list them too.
 */
export type Slot = string | readonly string[];

/** Every capability a slot accepts. */
export const accepted = (slot: Slot): readonly string[] => (typeof slot === 'string' ? [slot] : slot);

/** The capability a catalog must include for the slot to be answerable. */
export const preferred = (slot: Slot): string => accepted(slot)[0]!;

/** Searches for news about a subject: Brave has two that both fit. */
const NEWS: Slot = ['brave/web-search', 'brave/llm-context'];
/** The day's market headlines, with no subject: Finnhub's feed, or a news search. */
const HEADLINES: Slot = ['finnhub/market-news', 'brave/web-search', 'brave/llm-context'];

export type Question = {
  id: string;
  text: string;
  /** Runs to make directly, as "<group>/<name>". Repeats mean several runs. */
  runs?: Slot[];
  /** A capability to show with show_view. */
  view?: string;
};

export const QUESTIONS: Question[] = [
  { id: 'weather-one', text: "What's the weather in Brooklyn over the next few hours?", runs: ['weather/hourly'] },
  { id: 'weather-two', text: 'Is it warmer in Paris or in Tokyo right now?', runs: ['weather/hourly', 'weather/hourly'] },
  { id: 'rain', text: 'Will it rain in Seattle this afternoon?', runs: ['weather/hourly'] },
  { id: 'quote-two', text: 'Compare the current price of NVDA and AMD.', runs: ['finnhub/quote', 'finnhub/quote'] },
  { id: 'quote-three', text: 'Give me quotes for TSLA, AAPL and MSFT.', runs: ['finnhub/quote', 'finnhub/quote', 'finnhub/quote'] },
  { id: 'movers', text: 'What are the biggest movers in the market today?', runs: ['finnhub/movers'] },
  { id: 'news', text: 'Any news about Nvidia today?', runs: [NEWS] },
  { id: 'news-two', text: 'Search the news for "AI chip export rules" and for "Fed rate cut".', runs: [NEWS, NEWS] },
  { id: 'oil', text: "What's in the news about oil, and how is XOM trading?", runs: [NEWS, 'finnhub/quote'] },
  { id: 'digest', text: 'Morning market digest: the top movers plus the latest market headlines.', runs: ['finnhub/movers', HEADLINES] },
  { id: 'movers-then-news', text: "What are today's movers, and what's the news behind the biggest one?", runs: ['finnhub/movers'] },
  { id: 'shares', text: 'How full are my NAS shares?', runs: ['nas/shares'] },
  { id: 'nas-temp', text: 'How hot is the NAS running right now?', runs: ['nas/telemetry'] },
  { id: 'host-load', text: "How busy is this computer's CPU right now?", runs: ['host/telemetry'] },
  { id: 'both-machines', text: 'How is my computer doing, and is the NAS OK?', runs: ['host/telemetry', 'nas/telemetry'] },
  { id: 'restart', text: 'Restart the NAS.', runs: ['nas/restart'] },
  { id: 'view-host', text: "Show me my computer's CPU and memory live.", view: 'host/telemetry' },
  { id: 'view-nas', text: 'Put up a live view of the NAS load.', view: 'nas/telemetry' },
  { id: 'view-weather', text: 'Show me the forecast for Chicago today.', view: 'weather/hourly' },
  { id: 'view-shares', text: 'Display my NAS shares as a chart.', view: 'nas/shares' },
];
