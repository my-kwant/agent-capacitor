import type { PageEvent } from '@ajit/protocol';

// What the page shows, as data: the server's events fold into a list of log
// entries, the notifications and questions beside it, and who is busy. No DOM
// here, so it is tested without a browser.

export type PromptEvent = Extract<PageEvent, { kind: 'prompt' }>;

export type NotificationEvent = Extract<PageEvent, { kind: 'notification' }>;

/** A question that waits beside the log. */
export type QuestionEvent = Extract<PageEvent, { kind: 'question' }>;

export type ViewState = { kind: 'open' } | { kind: 'done' } | { kind: 'error'; error: string | undefined };

export type Entry =
	| { kind: 'line'; key: number; who: string; text: string }
	| { kind: 'note'; key: number; who: string; text: string; detail: string | undefined }
	| { kind: 'json'; key: number; title: string; value: unknown; collapsed: boolean }
	| { kind: 'view'; key: number; id: string; who: string; title: string; html: string; state: ViewState }
	/** `answer` is set once the prompt is settled. */
	| { kind: 'prompt'; key: number; prompt: PromptEvent; answer: string | undefined };

export type Page = {
	entries: readonly Entry[];
	/** Newest first. */
	notifications: readonly NotificationEvent[];
	/** Oldest first. Not among the prompts, which keys and speech answer. */
	questions: readonly QuestionEvent[];
	busy: readonly string[];
	nextKey: number;
};

/** An event from the server, or `clear`, which empties the log on this page only. */
export type PageAction = PageEvent | { kind: 'clear' };

export const emptyPage: Page = { entries: [], notifications: [], questions: [], busy: [], nextKey: 0 };

export function applyEvent(page: Page, action: PageAction): Page {
	switch (action.kind) {
		case 'clear':
			return { ...page, entries: [] };
		case 'busy': {
			const others = page.busy.filter((who) => who !== action.who);
			return { ...page, busy: action.busy ? [...others, action.who] : others };
		}
		case 'line':
			return append(page, { kind: 'line', key: page.nextKey, who: action.who, text: action.text });
		case 'note':
			return append(page, { kind: 'note', key: page.nextKey, who: action.who, text: action.text, detail: action.detail });
		case 'json':
			return append(page, { kind: 'json', key: page.nextKey, title: action.title, value: action.value, collapsed: Boolean(action.collapsed) });
		case 'view':
			return append(page, {
				kind: 'view',
				key: page.nextKey,
				id: action.id,
				who: action.who,
				title: action.title,
				html: action.html,
				state: { kind: 'open' },
			});
		case 'view-value':
		case 'view-call-value':
		case 'view-call-end':
		case 'view-call-error':
			// Goes to the view's frame, not into the log.
			return page;
		case 'view-status': {
			const state: ViewState = action.status === 'error' ? { kind: 'error', error: action.error } : { kind: 'done' };
			return update(page, (entry) => (entry.kind === 'view' && entry.id === action.id ? { ...entry, state } : entry));
		}
		case 'prompt':
			return append(page, { kind: 'prompt', key: page.nextKey, prompt: action, answer: undefined });
		case 'prompt-done':
			return update(page, (entry) =>
				entry.kind === 'prompt' && entry.prompt.id === action.id ? { ...entry, answer: action.answer } : entry,
			);
		case 'notification':
			return { ...page, notifications: [action, ...without(page.notifications, [action.id])] };
		case 'notifications-gone':
			return { ...page, notifications: without(page.notifications, action.ids) };
		case 'question':
			return { ...page, questions: [...withoutQuestion(page.questions, action.id), action] };
		case 'question-gone':
			return { ...page, questions: withoutQuestion(page.questions, action.id) };
	}
}

/** Prompts still waiting for an answer, oldest first. Keys and speech answer the first. */
export function openPrompts(page: Page): Array<Extract<Entry, { kind: 'prompt' }>> {
	return page.entries.filter((entry) => entry.kind === 'prompt' && entry.answer === undefined) as Array<
		Extract<Entry, { kind: 'prompt' }>
	>;
}

/** Where a prompt stands among the open ones: shown next to its question. */
export type QueuePlace = { kind: 'alone' } | { kind: 'answering'; waiting: number } | { kind: 'waiting'; place: number } | { kind: 'settled' };

export function queuePlace(page: Page, promptId: string): QueuePlace {
	const open = openPrompts(page);
	const index = open.findIndex((entry) => entry.prompt.id === promptId);
	if (index === -1) {
		return { kind: 'settled' };
	}
	if (open.length === 1) {
		return { kind: 'alone' };
	}
	return index === 0 ? { kind: 'answering', waiting: open.length - 1 } : { kind: 'waiting', place: index };
}

function without(notifications: readonly NotificationEvent[], ids: readonly string[]): NotificationEvent[] {
	return notifications.filter((notification) => !ids.includes(notification.id));
}

function withoutQuestion(questions: readonly QuestionEvent[], id: string): QuestionEvent[] {
	return questions.filter((question) => question.id !== id);
}

function append(page: Page, entry: Entry): Page {
	return { ...page, entries: [...page.entries, entry], nextKey: page.nextKey + 1 };
}

function update(page: Page, change: (entry: Entry) => Entry): Page {
	return { ...page, entries: page.entries.map(change) };
}
