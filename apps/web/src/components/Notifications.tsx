import type { NotificationEvent } from '../log.ts';
import { colorOf } from './Entries.tsx';

// The column beside the log. An agent chose the words, so they are plain text,
// always under its name, and nothing here looks like a prompt or can answer one.

export function Notifications({ notifications, onDismiss }: {
	notifications: readonly NotificationEvent[];
	onDismiss: (ids: string[]) => void;
}) {
	return (
		<aside id="notifications" aria-label="Notifications">
			<div className="heading">
				<span>notifications</span>
				<button onClick={() => onDismiss(notifications.map((notification) => notification.id))}>clear all</button>
			</div>
			<div role="log">
				{notifications.map((notification) => (
					<NotificationCard key={notification.id} notification={notification} onDismiss={() => onDismiss([notification.id])} />
				))}
			</div>
		</aside>
	);
}

function NotificationCard({ notification, onDismiss }: { notification: NotificationEvent; onDismiss: () => void }) {
	const { from, title, body, at, times } = notification;
	return (
		<div className="notification">
			<div className="from">
				<span style={{ color: colorOf(from) }}>{from}</span>
				<time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()}>
					{shortTime(at)}
				</time>
				{times > 1 && <span title={`Sent ${times} times`}>×{times}</span>}
				<button aria-label={`Dismiss: ${title}`} onClick={onDismiss}>
					✕
				</button>
			</div>
			<div className="title">{title}</div>
			{body && <div className="body">{body}</div>}
		</div>
	);
}

/** The time of day, with the date once it isn't today's. */
function shortTime(at: number): string {
	const when = new Date(at);
	const time = when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
	if (when.toDateString() === new Date().toDateString()) {
		return time;
	}
	return `${when.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`;
}
