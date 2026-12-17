import type { Notification } from '../capability/built-in/notify.ts';
import type { GateUi } from './ui.ts';

// Passes notifications to the user. Whoever sent one never learns what became of it:
// senders share a limit, so a program could otherwise signal a secret by using it up.

/** How many one sender may show in a window. */
export const MAX_PER_WINDOW = 20;
export const WINDOW_MS = 60_000;

const MAX_TITLE = 120;
const MAX_BODY = 1_000;

/** What one sender has sent since `startedAt`. */
export type Window = { startedAt: number; sent: number };

/** The window once one more is sent at `now`. */
export function afterSending(window: Window | undefined, now: number): Window {
	if (!window || now - window.startedAt >= WINDOW_MS) {
		return { startedAt: now, sent: 1 };
	}
	return { ...window, sent: window.sent + 1 };
}

/** Fitted to the column. Shortened, not refused: a long headline shouldn't fail the program. */
export function fitted({ title, body, key }: Notification): Notification {
	const fittedNotification: Notification = { title: shortened(title.replace(/\s+/g, ' ').trim(), MAX_TITLE) };
	if (body?.trim()) {
		fittedNotification.body = shortened(body.trim(), MAX_BODY);
	}
	if (key !== undefined) {
		fittedNotification.key = key;
	}
	return fittedNotification;
}

function shortened(text: string, maxLength: number): string {
	return text.length <= maxLength ? text : `${text.slice(0, maxLength - 1)}…`;
}

export class Notifier {
	private readonly windows = new Map<string, Window>();

	constructor(private readonly ui: GateUi) { }

	/** Shows it, unless `sender` is over its limit. The user is told once for each window. */
	send(sender: string, notification: Notification) {
		const window = afterSending(this.windows.get(sender), Date.now());
		this.windows.set(sender, window);
		if (window.sent <= MAX_PER_WINDOW) {
			this.ui.notify(sender, fitted(notification));
			return;
		}
		if (window.sent === MAX_PER_WINDOW + 1) {
			this.ui.log(sender, `sent more than ${MAX_PER_WINDOW} notifications in a minute. The rest of that minute's are not shown.`);
		}
	}
}
