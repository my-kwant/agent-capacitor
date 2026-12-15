// The fixed data behind the eval's capabilities. The leading "_" keeps the
// loader from treating this file as a capability. Tasks check answers against
// these values, so changing one changes what passes.

export const SHARES = [
	{ name: 'photos', usedGB: 812, quotaGB: 1000 },
	{ name: 'backups', usedGB: 1930, quotaGB: 2000 },
	{ name: 'media', usedGB: 2410, quotaGB: 4000 },
	{ name: 'documents', usedGB: 38, quotaGB: 200 },
];

export const QUOTES: Record<string, { price: number; changePercent: number; volume: number }> = {
	AAPL: { price: 394.92, changePercent: 2.14, volume: 41_200_000 },
	NVDA: { price: 181.27, changePercent: -4.81, volume: 38_900_000 },
	MSFT: { price: 512.6, changePercent: -0.83, volume: 17_300_000 },
	TSLA: { price: 288.15, changePercent: 7.62, volume: 52_100_000 },
	AMD: { price: 142.33, changePercent: 5.05, volume: 29_800_000 },
	META: { price: 701.44, changePercent: -3.37, volume: 12_600_000 },
};

export const MOVERS = ['TSLA', 'AMD', 'NVDA', 'META', 'AAPL', 'MSFT'].map((symbol) => ({
	symbol,
	changePercent: QUOTES[symbol]!.changePercent,
	price: QUOTES[symbol]!.price,
}));

/** The top headline for each symbol a fan-out should find. */
export const HEADLINES: Record<string, string> = {
	TSLA: 'Tesla jumps as robotaxi permits widen',
	AMD: 'AMD wins hyperscaler GPU order',
	NVDA: 'Nvidia slides on export review',
	META: 'Meta falls after ad pricing warning',
	AAPL: 'Apple climbs on services record',
	MSFT: 'Microsoft dips as capex guidance rises',
};

/** What either news search finds: a mover's top headline when the query names one. */
export function searchHits(query: string): { title: string; url: string }[] {
	const symbol = Object.keys(HEADLINES).find((s) => new RegExp(`\\b${s}\\b`, 'i').test(query));
	const title = symbol ? HEADLINES[symbol]! : `Markets steady as investors weigh "${query}"`;
	const base = `https://news.example/${encodeURIComponent(query)}`;
	return [
		{ title, url: `${base}/1` },
		{ title: `More on ${query}`, url: `${base}/2` },
	];
}

/** General market news only: no mover's headline is here, so a digest still has to search for each one. */
export const MARKET_NEWS = [
	{ headline: 'Stocks mixed ahead of central bank week', summary: 'Investors weigh rate decisions due Thursday.', datetime: 1797116400 },
	{ headline: 'Oil slips as supply worries ease', summary: 'Crude fell for a third session.', datetime: 1797112800 },
	{ headline: 'Treasury yields edge higher', summary: 'The 10-year rose two basis points.', datetime: 1797109200 },
];

/** Midnight on 12 December 2026, New York time: when the fixtures start. */
export const FIXTURE_START_MS = Date.parse('2026-12-12T00:00:00-05:00');

/** Trades wobble a cent either side of the quote, so a stream of them has something to show. */
export const tradePrice = (symbol: string, i: number) => Math.round((QUOTES[symbol]!.price + [0, 0.01, -0.01][i % 3]!) * 100) / 100;

/** Brooklyn's afternoon rain peaks at 70% at 15:00. */
export const HOURS = Array.from({ length: 48 }, (_, h) => ({
	time: `2026-12-${String(12 + Math.floor(h / 24)).padStart(2, '0')}T${String(h % 24).padStart(2, '0')}:00:00-05:00`,
	temperatureC: [4.8, 4.1, 3.6, 3.2, 2.9, 2.7, 2.6, 2.5, 3.1, 4.4, 5.8, 7.0, 7.9, 8.5, 8.8, 8.6, 7.7, 6.4, 5.2, 4.0, 3.1, 2.4, 2.0, 1.7][h % 24]!,
	humidityPercent: 63,
	windKmh: 12,
	rainChancePercent: [1, 1, 1, 0, 0, 0, 2, 2, 5, 10, 15, 25, 40, 55, 65, 70, 50, 30, 15, 5, 2, 1, 1, 1][h % 24]!,
}));

/** Host CPU loads for successive readings: the mean of the first five is 30. */
const LOADS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 95];

export const hostReading = (i: number) => ({
	os: { hostName: 'workstation', name: 'Ubuntu', kernel: '7.0.0-48-generic', arch: 'x64' },
	cpu: { name: 'AMD Ryzen 5 9600X 6-Core Processor', threads: 12, loadPercent: LOADS[i % LOADS.length]!, clockGHz: 3.69 },
	memory: { usedGiB: 16.1, totalGiB: 30, usedPercent: 53.7 },
	swap: { usedGiB: 1.3, totalGiB: 8 },
});

export const nasReading = (i: number) => ({ cpuPercent: 40 + (i % 3), memoryPercent: 88, tempC: 43 });

/**
 * Waits `ms`, or until aborted. Streams keep a real pace (the NAS about every
 * second, the host at its pollIntervalMs), so a run's time limit bites as it
 * would in the app. Resolves false when aborted.
 */
export const pause = (ms: number, signal: AbortSignal) =>
	new Promise<boolean>((resolve) => {
		if (signal.aborted) return resolve(false);
		const timer = setTimeout(() => resolve(true), ms);
		signal.addEventListener('abort', () => (clearTimeout(timer), resolve(false)), { once: true });
	});

// ─── Garden ──────────────────────────────────────────────────────────────────

/** The valve's opening, which caps/garden/set-valve changes. One per process: garden tasks run one at a time. */
const garden = { valvePercent: 40 };
export const valvePercent = () => garden.valvePercent;
export const setValvePercent = (percent: number) => void (garden.valvePercent = percent);
/** Before each episode. */
export const resetGarden = () => setValvePercent(40);

export const soilReading = (i: number) => ({ moisturePercent: 31 + (i % 2) });
export const airReading = (i: number) => ({ celsius: 18.5, humidityPercent: 64 + (i % 2) });
