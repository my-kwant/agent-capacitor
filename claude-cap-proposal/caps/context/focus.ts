import { z } from 'zod';
import { stream } from '@ajit/core/define';
import { notWired } from '../_wire.ts';

// Window titles leak a lot (document names, chat partners, sites). The raw
// stream is sensitive; most uses only need the kind of work, which isn't.

const Activity = z.enum(['coding', 'writing', 'meeting', 'reading', 'chatting', 'media', 'gaming', 'idle', 'other']);

export default stream({
	description: 'The app and window the user has in front, and what kind of work it is',
	sensitive: true,
	external: false,
	output: z.object({
		app: z.string().describe('Such as "Zed" or "Firefox"'),
		title: z.string().describe('The window title'),
		activity: Activity,
		forSec: z.number().describe('Seconds on this window'),
	}),
	run: async function* () {
		notWired('the desktop session (e.g. a compositor or window-manager query), classified by app');
	},
	projections: {
		activity: {
			description: 'Only the kind of work, without app or title',
			output: z.object({ activity: Activity, forSec: z.number() }),
			sensitive: false,
			transform: ({ activity, forSec }) => ({ activity, forSec }),
		},
	},
});
