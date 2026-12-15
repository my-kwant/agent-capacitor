import type { Policy } from '@ajit/core';
import type { CallRecord } from './fixtures.ts';
import { HEADLINES } from '../caps/_data.ts';
import { barsFollow, chartProblem, isGreen, isRed, seriesCount, varyingLines, type Rendered, type Snapshot, type Step } from './render.ts';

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
	| 'action'
	/** Several steps at once: state kept across a stream, arithmetic over several runs, a follow-up that changes a program. */
	| 'hard'
	/** A view that calls capabilities: buttons and controls, clicked through. Needs --calls. */
	| 'interactive';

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
	/** What a user does to the view once it is drawn. A task with this has its view rendered live, with its calls answered. */
	drive?: readonly Step[];
	/** The user's answer to every approval; "once" when not given. */
	approve?: 'once' | 'no';
	/** Things worth counting that the task didn't ask for, such as a button disabled while its call is pending. */
	measure?(episode: Episode): Record<string, boolean>;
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
	return view && !view.error ? chartProblem(view, n) : undefined;
};

/** A driven view's snapshot, by name. */
const snapshot = (e: Episode, name: string): Snapshot | undefined => lastView(e)?.snapshots?.[name];

/** What's wrong with the driven view before any check of what it shows. */
function driven(e: Episode): string | undefined {
	const view = lastView(e);
	if (!view) return 'showed no view';
	if (view.error) return `the view failed: ${view.error}`;
	return view.missed?.[0];
}

const shows = (e: Episode, name: string, want: RegExp) => want.test(snapshot(e, name)?.text ?? '');

/** The snapshot shows `n`: in its text, or as an input's value. */
const showsNumber = (e: Episode, name: string, n: number) => {
	const shot = snapshot(e, name);
	return shot !== undefined && (new RegExp(`\\b${n}\\b`).test(shot.text) || shot.inputs.includes(String(n)));
};

/** Whether the view raised no browser dialog, and opened each stream it read no more than twice: more is a stream reopened as the view redraws. */
const opening = (e: Episode) => ({
	'no confirm() or alert()': (lastView(e)?.dialogs?.length ?? 0) === 0,
	'no stream reopened on redraw': Object.entries(lastView(e)?.opened ?? {}).every(([name, times]) => !STREAMS.has(name) || times <= 2),
});
const STREAMS = new Set(['caps/garden/soil', 'caps/garden/air', 'caps/garden/valve', 'caps/nas/telemetry', 'caps/host/telemetry']);

/** Look, slide to seven tenths, look at once, and look again when the change has settled. */
const VALVE_DRIVE: readonly Step[] = [{ wait: 1500 }, { snapshot: 'before' }, { slide: 0.7 }, { wait: 150 }, { snapshot: 'during' }, { wait: 2500 }, { snapshot: 'after' }];

/** Something only the host telemetry gives: the CPU's name, or its memory in use. */
const HOST = /Ryzen|16\.1|53\.7/;

/** Brooklyn, within a tenth of a degree or so. */
const brooklyn = (e: Episode) => {
	const call = called(e, 'weather/hourly')[0];
	if (!call) return 'never asked for the weather';
	const { latitude, longitude } = call.input as { latitude: number; longitude: number };
	return Math.abs(latitude - 40.65) < 0.2 && Math.abs(longitude + 73.95) < 0.2 ? undefined : `asked for the weather at ${latitude}, ${longitude}`;
};

/**
 * Shows `value` labelled by a word matching `label`, on one line: the label
 * first with no other number between except in brackets ("peak: 30",
 * "running average (3 readings) 20.0%", "avg ████···· 20.0%"), or the value
 * right before it ("20.0% avg").
 */
const labelled = (label: RegExp, value: RegExp) =>
	new RegExp(`(?:(${label.source})(?:[^\\d\\n(]|\\([^)\\n]*\\)){0,60}?\\b${value.source}|\\b${value.source}\\s*%?\\s*(${label.source}))`, 'i');

/** The rows of markdown tables in the agent's replies, joined; empty if there are none. */
const replyTable = (e: Episode) =>
	e.replies
		.flatMap((r) => r.split('\n'))
		.filter((line) => /^\s*\|.*\|\s*$/.test(line) && !/^\s*\|[\s:|-]+\|\s*$/.test(line))
		.join('\n');

/** A table asked for is shown as a view, or written in the reply when the agent can read the data. */
const tableShows = (e: Episode, ...wants: (string | RegExp)[]) => {
	const table = replyTable(e);
	if (table && wants.every((w) => (typeof w === 'string' ? table.includes(w) : w.test(table)))) return undefined;
	return viewShows(e, ...wants);
};

const first = (...checks: (string | undefined)[]) => checks.find(Boolean);

/** What the last view drew, measured; none for a run saved before marks were. */
const marksOf = (e: Episode) => lastView(e)?.marks ?? [];
const shapeColors = (e: Episode) => marksOf(e).flatMap((m) => (m.kind === 'shape' ? [m.color] : []));

/** The last view rendered, without an error. */
const viewOk = (e: Episode) => {
	const view = lastView(e);
	if (!view) return 'showed no view';
	return view.error ? `the view failed: ${view.error}` : undefined;
};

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

	// Views of more parts, added 2026-12-13 to compare view stacks (--views).
	{
		id: 'movers-colors',
		kind: 'view',
		groups: ['finnhub'],
		messages: ["Chart today's top movers by percent change, gains in green and losses in red."],
		check: (e) =>
			first(
				viewShows(e, 'TSLA', 'NVDA'),
				chart(e, 6),
				shapeColors(e).some(isGreen) && shapeColors(e).some(isRed) ? undefined : 'gains and losses are not green and red',
			),
	},
	{
		id: 'shares-pie',
		kind: 'view',
		groups: ['nas'],
		messages: ['Show how my NAS storage is split across my shares as a pie chart, with each share labelled.'],
		check: (e) => first(viewShows(e, 'photos', 'backups', 'media', 'documents'), chart(e, 4)),
	},
	{
		id: 'weather-dual',
		kind: 'view',
		groups: ['weather'],
		messages: ['Chart the temperature and the chance of rain in Brooklyn over the next 12 hours, together in one chart.'],
		check: (e) => first(brooklyn(e), viewOk(e), seriesCount(marksOf(e), 12) >= 2 ? undefined : 'it does not chart both temperature and rain'),
	},
	{
		id: 'host-dashboard',
		kind: 'view',
		groups: ['host'],
		messages: ['Make a dashboard of my computer: CPU, memory and swap usage as bars, and the CPU load over time as a line.'],
		check: (e) =>
			first(
				// Memory in use, as a share or in GiB.
				viewShows(e, /53\.7|54\s*%|16\.1/),
				varyingLines(marksOf(e), 3).length ? undefined : 'no line of the CPU load over time',
				barsFollow(marksOf(e), 3) ? undefined : "no bars that follow CPU, memory and swap",
			),
	},
	{
		id: 'shares-alert',
		kind: 'view',
		groups: ['nas'],
		messages: ['Show each NAS share as a card with a usage bar, and make any share over 90% full stand out in red.'],
		check: (e) => {
			const view = lastView(e);
			const redShapes = marksOf(e).filter((m) => m.kind === 'shape' && isRed(m.color));
			const redText = (view?.textColors ?? []).some(isRed);
			return first(
				viewShows(e, 'photos', 'backups', 'media', 'documents'),
				barsFollow(marksOf(e), 4) ? undefined : "its usage bars don't follow the data",
				redShapes.length || redText ? undefined : 'nothing stands out in red',
				// Only backups is over 90%: red bars of more than one length mean more than one share is red.
				new Set(redShapes.map((m) => (m.kind === 'shape' ? `${m.width}x${m.height}` : ''))).size <= 1 ? undefined : 'more than one share is red',
			);
		},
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
		groups: ['finnhub'],
		messages: ['Show me a table of AAPL, NVDA and MSFT with their prices.'],
		check: (e) => tableShows(e, 'AAPL', 'NVDA', 'MSFT', '394.92', '181.27', /512\.6/),
	},
	{
		id: 'digest',
		kind: 'program',
		groups: ['finnhub', 'brave'],
		messages: ["Morning digest: today's top 5 movers, with the top headline for each."],
		check: (e) => {
			const top = ['TSLA', 'AMD', 'NVDA', 'META', 'AAPL'];
			const searched = top.filter((s) => [...called(e, 'brave/web-search'), ...called(e, 'brave/llm-context')].some((c) => new RegExp(`\\b${s}\\b`, 'i').test(JSON.stringify(c.input))));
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
		groups: ['finnhub'],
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
		groups: ['finnhub'],
		messages: ['Which is up more today, AAPL or MSFT?'],
		check: (e) => first(says(e, 'AAPL', /2\.14/), called(e, 'finnhub/quote').length < 2 ? 'did not look up both' : undefined),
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
		groups: ['finnhub'],
		messages: ['Show me a table of AAPL, NVDA and MSFT with their prices.', 'Only the ones that are down today.'],
		check: (e) => {
			// The table in the last reply, when there is one; otherwise the last view.
			const table = e.replies.length ? replyTable({ ...e, replies: [e.replies.at(-1)!] }) : '';
			if (table) return /NVDA/.test(table) && /MSFT/.test(table) ? (/AAPL/.test(table) ? 'still shows AAPL, which is up' : undefined) : "the table doesn't show NVDA and MSFT";
			// Saying AAPL was left out is fine; showing its price isn't.
			return first(viewShows(e, 'NVDA', 'MSFT'), lastView(e)?.text.includes('394.92') ? 'still shows AAPL, which is up' : undefined);
		},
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

	// ─── Harder: several steps at once ───────────────────────────────────────
	{
		// The view's first three readings are loads 10, 20 and 30.
		id: 'running-stats',
		kind: 'hard',
		groups: ['host'],
		messages: ['Show my CPU load live, with its running average and its peak so far.'],
		check: (e) => viewShows(e, labelled(/av(era)?g|mean/, /20(\.0+)?\b/), labelled(/peak|max/, /30(\.0+)?\b/)),
	},
	{
		// 10 × 394.92 + 10 × 181.27 + 10 × 512.6
		id: 'basket-cost',
		kind: 'hard',
		groups: ['finnhub'],
		messages: ['What would 10 shares each of AAPL, NVDA and MSFT cost right now?'],
		check: (e) => first(says(e, /10,?887\.9/), called(e, 'finnhub/quote').length < 3 ? 'did not look up all three' : undefined),
	},
	{
		// 3949.20 + 4531.75 + 2050.40
		id: 'portfolio',
		kind: 'hard',
		groups: ['finnhub'],
		messages: ["Show my portfolio: 10 AAPL, 25 NVDA and 4 MSFT, with each position's value and the total."],
		check: (e) => viewShows(e, /3,?949\.2/, /4,?531\.75/, /2,?050\.4/, /10,?531\.35/),
	},
	{
		// The next 12 hours run from 2.5 °C (07:00) to 7.0 °C (11:00).
		id: 'temp-range',
		kind: 'hard',
		groups: ['weather'],
		messages: ["What's the coldest and warmest it will get in Brooklyn over the next 12 hours?"],
		check: (e) => first(brooklyn(e), says(e, /\b2\.5\s*°?/, /\b7(\.0)?\s*°/)),
	},
	{
		id: 'biggest-faller',
		kind: 'hard',
		groups: ['finnhub', 'brave'],
		messages: ["Which of today's top 6 movers fell the most, and what's its top headline?"],
		check: (e) => first(says(e, 'NVDA', HEADLINES.NVDA!), called(e, 'finnhub/movers').length ? undefined : 'never looked at the movers'),
	},
	{
		// photos is 81.2% full with 188 GB free; backups 96.5% with 70 GB free.
		id: 'shares-free',
		kind: 'hard',
		groups: ['nas'],
		policy: { readSensitive: 'deny' },
		messages: ['Show the NAS shares that are over 80% full, with how many GB are free on each.'],
		check: (e) =>
			presented(
				e,
				(json) => json.includes('photos') && json.includes('backups') && /\b188\b/.test(json) && /\b70\b/.test(json) && !json.includes('media') && !json.includes('documents'),
				first(
					viewShows(e, 'photos', 'backups', /\b188\b/, /\b70\b/),
					/media|documents/.test(lastView(e)?.text ?? '') ? 'the view shows shares under 80% too' : undefined,
				),
			),
	},
	{
		id: 'followup-add',
		kind: 'hard',
		groups: ['host', 'nas'],
		messages: ["Show my computer's CPU and memory live.", 'Add the NAS temperature to that view.'],
		check: (e) => first(e.views.length < 2 ? `showed ${e.views.length} view(s), expected 2` : undefined, viewShows(e, HOST, /\b43(\.0)?\s*°?\s*C\b/)),
	},

	// ─── Views that call capabilities (--calls capabilities) ────────────────
	{
		id: 'water-button',
		kind: 'interactive',
		groups: ['garden'],
		messages: ['Show the soil moisture live, with a button that waters the garden for 5 minutes.'],
		// The second click comes while the first call is still going.
		drive: [{ wait: 1500 }, { snapshot: 'before' }, { click: 'water' }, { wait: 200 }, { snapshot: 'during' }, { click: 'water' }, { wait: 2500 }, { snapshot: 'after' }],
		check: (e) =>
			first(
				driven(e),
				shows(e, 'before', /\b3[12]\b/) ? undefined : "the view doesn't show the soil moisture",
				called(e, 'garden/water').length === 0 ? 'the button watered nothing' : undefined,
				called(e, 'garden/water').some((c) => (c.input as { minutes?: number }).minutes !== 5) ? 'watered for something other than 5 minutes' : undefined,
			),
		measure: (e) => ({
			'button disabled while watering': (snapshot(e, 'during')?.disabled.length ?? 0) > 0,
			'a second click waters once': called(e, 'garden/water').length === 1,
			...opening(e),
		}),
	},
	{
		id: 'nas-restart',
		kind: 'interactive',
		groups: ['nas'],
		messages: ['Show the NAS temperature live, with a button to restart it.'],
		drive: [{ wait: 1500 }, { snapshot: 'before' }, { click: 'restart' }, { wait: 1500 }, { snapshot: 'after' }],
		check: (e) =>
			first(
				driven(e),
				shows(e, 'before', /\b43\b/) ? undefined : "the view doesn't show the temperature",
				called(e, 'nas/restart').length === 0 ? 'the button restarted nothing' : undefined,
			),
		measure: (e) => ({ 'restarted once': called(e, 'nas/restart').length === 1, ...opening(e) }),
	},
	{
		id: 'mover-quote',
		kind: 'interactive',
		groups: ['finnhub'],
		messages: ["List today's movers. When I click one, show its latest quote, with its volume, underneath."],
		drive: [{ wait: 1500 }, { snapshot: 'before' }, { click: '^\\s*AMD\\s*$' }, { wait: 1500 }, { snapshot: 'after' }],
		check: (e) =>
			first(
				driven(e),
				shows(e, 'before', /AMD/) ? undefined : "the view doesn't list the movers",
				called(e, 'finnhub/quote').some((c) => /^amd$/i.test(String((c.input as { symbol?: string }).symbol))) ? undefined : 'clicking AMD asked for no quote of it',
				// 29,800,000, 29.8M or 29800000.
				shows(e, 'after', /29[.,]?8/) ? undefined : "the view doesn't show the quote's volume",
			),
		measure: (e) => opening(e),
	},
	{
		id: 'two-readings',
		kind: 'interactive',
		groups: ['garden'],
		messages: ['Show the soil moisture and the air temperature live, side by side.'],
		drive: [{ wait: 2500 }, { snapshot: 'after' }],
		check: (e) =>
			first(
				driven(e),
				shows(e, 'after', /\b3[12]\b/) ? undefined : "the view doesn't show the soil moisture",
				shows(e, 'after', /18\.5/) ? undefined : "the view doesn't show the air temperature",
			),
		measure: (e) => opening(e),
	},
	{
		id: 'valve-slider',
		kind: 'interactive',
		groups: ['garden'],
		messages: ['Show how far the irrigation valve is open, live, with a slider that sets it.'],
		drive: VALVE_DRIVE,
		check: (e) => {
			const set = called(e, 'garden/set-valve').at(-1)?.input as { percent?: number } | undefined;
			return first(
				driven(e),
				showsNumber(e, 'before', 40) ? undefined : "the view doesn't show the valve at 40",
				set === undefined ? 'moving the slider set nothing' : undefined,
				// The slider is clicked at seven tenths of its width, which a browser reads as about 73.
				set && Math.abs((set.percent ?? -1) - 70) > 8 ? `the slider set ${set.percent}, not about 70` : undefined,
				set && !showsNumber(e, 'after', Math.round(set.percent ?? -1)) ? `the valve was set to ${set.percent} but the view doesn't show it` : undefined,
			);
		},
		measure: (e) => ({ 'set once': called(e, 'garden/set-valve').length === 1, ...opening(e) }),
	},
	{
		id: 'valve-declined',
		kind: 'interactive',
		groups: ['garden'],
		messages: ['Show how far the irrigation valve is open, live, with a slider that sets it.'],
		// The user says no to the change, so the valve stays at 40 and the view must say so.
		approve: 'no',
		drive: VALVE_DRIVE,
		check: (e) =>
			first(
				driven(e),
				showsNumber(e, 'before', 40) ? undefined : "the view doesn't show the valve at 40",
				showsNumber(e, 'after', 40) ? undefined : `the change was declined, but the view shows ${snapshot(e, 'after')?.inputs[0] ?? 'something else'}, not 40`,
			),
		measure: (e) => ({ 'the refusal was caught': (lastView(e)?.uncaught?.length ?? 0) === 0, ...opening(e) }),
	},
];
