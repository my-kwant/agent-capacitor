import { z } from 'zod';
import { request } from '@ajit/core/define';

const MAIL = [
	{ from: 'dr.lee@clinic.example', subject: 'Your biopsy results' },
	{ from: 'billing@clinic.example', subject: 'Invoice for oncology consult' },
	{ from: 'team@work.example', subject: 'Offsite agenda' },
];

// A search that takes input, with a count marked not sensitive. The agent picks
// the query, so the count answers yes-or-no questions about the mail: the
// accepted risk of finding 3, which the developer took by declassifying it.
export default request({
	description: 'Search your mail',
	sensitive: true,
	untrusted: true,
	external: false,
	input: z.object({ query: z.string() }),
	output: z.object({ messages: z.array(z.object({ from: z.string(), subject: z.string() })) }),
	run: async ({ query }) => {
		const needle = query.toLowerCase();
		return { messages: MAIL.filter((mail) => `${mail.from} ${mail.subject}`.toLowerCase().includes(needle)) };
	},
	projections: {
		count: {
			description: 'How many messages match',
			output: z.object({ count: z.number() }),
			sensitive: false,
			transform: ({ messages }) => ({ count: messages.length }),
		},
	},
});
