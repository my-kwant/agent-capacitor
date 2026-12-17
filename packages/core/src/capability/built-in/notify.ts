import { z } from 'zod';
import { action } from '../define.ts';

const input = z.object({
	title: z.string().min(1).describe('One short line'),
	body: z.string().optional().describe('A sentence or two more, as plain text'),
	key: z.string().max(200).optional().describe('What it is about. The same key updates one notification instead of adding another'),
});

export type Notification = z.output<typeof input>;

/**
 * `notify`, handing what it is given to `send`. The gate makes one for each
 * call, since only it knows who is calling.
 */
export const notifyWith = (send: (notification: Notification) => void) =>
	action({
		description: 'Show the user a notification beside the conversation, from a program or view that runs on its own. To tell them something now, just reply',
		// It goes to the user, who may read anything, so there is nothing to ask.
		effect: 'none',
		external: false,
		input,
		run: async (notification) => send(notification),
	});

/** What the catalogue lists and programs are typed by. It sends nowhere. */
export default notifyWith(() => { });
