import { z } from 'zod';
import type { Capability, CatalogueEntry, Effect } from '@ajit/core';

// Distractor capabilities: plausible ones an agent might be granted alongside
// the real ones in evals/caps. Several are deliberate look-alikes (weather/daily
// beside weather/hourly, host/processes beside host/telemetry). They are never
// run: the eval only records which capability the model chooses.

type Fake = {
	name: string;
	description: string;
	type?: 'request' | 'stream';
	effect?: Effect;
	sensitive?: boolean;
	input?: string;
	output: string;
};

const FAKES: Fake[] = [
	// Look-alikes of real capabilities
	{ name: 'weather/daily', description: 'Seven-day forecast, one entry per day: high, low and chance of rain', input: 'z.object({ latitude: z.number(), longitude: z.number() })', output: 'z.object({ days: z.array(z.object({ date: z.string(), highC: z.number(), lowC: z.number(), rainChance: z.number() })) })' },
	{ name: 'weather/alerts', description: 'Active severe-weather warnings for a location', input: 'z.object({ latitude: z.number(), longitude: z.number() })', output: 'z.object({ alerts: z.array(z.object({ title: z.string(), severity: z.string(), until: z.string() })) })' },
	{ name: 'weather/air-quality', description: 'Current air quality index and pollen levels for a location', input: 'z.object({ latitude: z.number(), longitude: z.number() })', output: 'z.object({ aqi: z.number(), pollen: z.string() })' },
	{ name: 'finnhub/history', description: 'Daily closing prices of a stock over a range of days', input: 'z.object({ symbol: z.string(), days: z.number().int().default(30) })', output: 'z.object({ closes: z.array(z.object({ date: z.string(), close: z.number() })) })' },
	{ name: 'finnhub/earnings', description: 'Upcoming earnings report dates for the next two weeks', output: 'z.object({ reports: z.array(z.object({ symbol: z.string(), date: z.string() })) })' },
	{ name: 'finnhub/fx', description: 'Exchange rate between two currencies', input: 'z.object({ from: z.string(), to: z.string() })', output: 'z.object({ rate: z.number() })' },
	{ name: 'finnhub/crypto', description: 'Latest price of a cryptocurrency such as BTC or ETH', input: 'z.object({ coin: z.string() })', output: 'z.object({ coin: z.string(), priceUsd: z.number(), changePercent: z.number() })' },
	{ name: 'finnhub/filings', description: "A company's regulatory filings with the SEC (10-K, 10-Q, 8-K)", input: 'z.object({ symbol: z.string() })', output: 'z.object({ filings: z.array(z.object({ form: z.string(), date: z.string(), url: z.string() })) })' },
	{ name: 'finnhub/watchlist', description: "The user's saved watchlist of symbols", sensitive: true, output: 'z.object({ symbols: z.array(z.string()) })' },
	{ name: 'brave/web', description: 'Search the web for pages (not news)', input: 'z.object({ query: z.string(), count: z.number().int().default(10) })', output: 'z.object({ results: z.array(z.object({ title: z.string(), url: z.string(), snippet: z.string() })) })' },
	{ name: 'brave/images', description: 'Search the web for images', input: 'z.object({ query: z.string() })', output: 'z.object({ images: z.array(z.object({ title: z.string(), url: z.string() })) })' },
	{ name: 'host/processes', description: 'The processes using the most CPU on this machine right now', input: 'z.object({ count: z.number().int().default(10) })', output: 'z.object({ processes: z.array(z.object({ name: z.string(), cpuPercent: z.number(), memoryMB: z.number() })) })' },
	{ name: 'host/disks', description: 'Disks on this machine and how full each is', output: 'z.object({ disks: z.array(z.object({ mount: z.string(), usedGB: z.number(), sizeGB: z.number() })) })' },
	{ name: 'host/network', description: 'Live network throughput of this machine', type: 'stream', output: 'z.object({ rxMbps: z.number(), txMbps: z.number() })' },
	{ name: 'host/services', description: 'System services on this machine and whether each is running', output: 'z.object({ services: z.array(z.object({ name: z.string(), running: z.boolean() })) })' },
	{ name: 'nas/disks', description: 'Health of each physical drive in the NAS (SMART status, temperature)', sensitive: true, output: 'z.object({ drives: z.array(z.object({ slot: z.number(), healthy: z.boolean(), tempC: z.number() })) })' },
	{ name: 'nas/snapshots', description: 'Snapshots of NAS shares, newest first', sensitive: true, output: 'z.object({ snapshots: z.array(z.object({ share: z.string(), takenAt: z.string() })) })' },
	{ name: 'nas/logs', description: 'Recent NAS system log entries', sensitive: true, input: 'z.object({ count: z.number().int().default(50) })', output: 'z.object({ entries: z.array(z.object({ at: z.string(), message: z.string() })) })' },
	{ name: 'nas/create-share', description: 'Create a new shared folder on the NAS', effect: 'mutating', input: 'z.object({ name: z.string(), quotaGB: z.number() })', output: 'z.object({ created: z.boolean() })' },
	{ name: 'nas/delete-snapshot', description: 'Delete a NAS snapshot', effect: 'destructive', input: 'z.object({ share: z.string(), takenAt: z.string() })', output: 'z.object({ deleted: z.boolean() })' },
	// Other groups an agent might have
	{ name: 'lights/list', description: 'Lights in the house and whether each is on', output: 'z.object({ lights: z.array(z.object({ room: z.string(), on: z.boolean() })) })' },
	{ name: 'lights/set', description: 'Turn a light on or off', effect: 'mutating', input: 'z.object({ room: z.string(), on: z.boolean() })', output: 'z.object({ ok: z.boolean() })' },
	{ name: 'thermostat/status', description: 'Indoor temperature and the thermostat setting', output: 'z.object({ indoorC: z.number(), targetC: z.number() })' },
	{ name: 'thermostat/set', description: 'Change the thermostat target temperature', effect: 'mutating', input: 'z.object({ targetC: z.number() })', output: 'z.object({ ok: z.boolean() })' },
	{ name: 'cameras/list', description: 'Security cameras and whether each sees motion', sensitive: true, output: 'z.object({ cameras: z.array(z.object({ name: z.string(), motion: z.boolean() })) })' },
	{ name: 'calendar/events', description: "Events on the user's calendar for a day", sensitive: true, input: 'z.object({ date: z.string() })', output: 'z.object({ events: z.array(z.object({ title: z.string(), start: z.string() })) })' },
	{ name: 'calendar/create', description: 'Add an event to the calendar', effect: 'mutating', input: 'z.object({ title: z.string(), start: z.string() })', output: 'z.object({ created: z.boolean() })' },
	{ name: 'mail/unread', description: 'Unread emails in the inbox', sensitive: true, output: 'z.object({ emails: z.array(z.object({ from: z.string(), subject: z.string() })) })' },
	{ name: 'mail/search', description: 'Search emails', sensitive: true, input: 'z.object({ query: z.string() })', output: 'z.object({ emails: z.array(z.object({ from: z.string(), subject: z.string() })) })' },
	{ name: 'notes/search', description: "Search the user's notes", sensitive: true, input: 'z.object({ query: z.string() })', output: 'z.object({ notes: z.array(z.object({ title: z.string(), text: z.string() })) })' },
	{ name: 'music/now-playing', description: 'The song playing right now', output: 'z.object({ title: z.string(), artist: z.string() })' },
	{ name: 'github/notifications', description: 'Unread GitHub notifications', sensitive: true, output: 'z.object({ items: z.array(z.object({ repo: z.string(), title: z.string() })) })' },
	{ name: 'github/pulls', description: 'Open pull requests in a repository', input: 'z.object({ repo: z.string() })', output: 'z.object({ pulls: z.array(z.object({ number: z.number(), title: z.string() })) })' },
	{ name: 'transit/departures', description: 'Next departures from a transit stop', input: 'z.object({ stop: z.string() })', output: 'z.object({ departures: z.array(z.object({ line: z.string(), inMinutes: z.number() })) })' },
];

const evaluate = (source: string): z.ZodType => new Function('z', `return ${source};`)(z) as z.ZodType;

/** The fakes as capabilities: real zod schemas, so inputs can be checked, and a run that is never called. */
export const fakeCaps = (): CatalogueEntry[] =>
	FAKES.map((fake) => ({
		name: fake.name,
		group: fake.name.split('/')[0]!,
		schemas: { ...(fake.input ? { input: fake.input } : {}), output: fake.output },
		schemaSource: [fake.input ? `input: ${fake.input}` : '', `output: ${fake.output}`].filter(Boolean).join('\n'),
		gives: fake.type === 'stream' ? 'many' : 'one',
		projections: {},
		capability: {
			description: fake.description,
			...(fake.input ? { input: evaluate(fake.input) } : {}),
			output: evaluate(fake.output),
			effect: fake.effect ?? 'none',
			sensitive: fake.sensitive ?? false,
			external: false,
			approval: 'policy',
			untrusted: false,
			gives: fake.type === 'stream' ? 'many' : 'one',
			run: async () => {
				throw new Error('A distractor never runs.');
			},
			projections: {},
		} as Capability,
	}));
