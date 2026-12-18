import type { NotificationEvent, QuestionEvent } from '../log.ts';
import { colorOf } from './Entries.tsx';

// The column beside the log: the runtime's questions that wait, then
// notifications. An agent chose a notification's words, so they are plain text,
// always under its name, and it has no buttons but its own ✕ and nothing of a
// question's look.

export function Notifications({ notifications, questions, onDismiss, onAnswer }: {
	notifications: readonly NotificationEvent[];
	questions: readonly QuestionEvent[];
	onDismiss: (ids: string[]) => void;
	onAnswer: (id: string, answer: string) => void;
}) {
	return (
		<aside id="notifications" aria-label="Notifications">
			{questions.length > 0 && (
				<section aria-label="Waiting for you">
					<div className="heading">waiting for you</div>
					{questions.map((question) => (
						<QuestionCard key={question.id} question={question} onAnswer={(answer) => onAnswer(question.id, answer)} />
					))}
				</section>
			)}
			{notifications.length > 0 && (
				<div className="heading">
					<span>notifications</span>
					<button onClick={() => onDismiss(notifications.map((notification) => notification.id))}>clear all</button>
				</div>
			)}
			<div role="log">
				{notifications.map((notification) => (
					<NotificationCard key={notification.id} notification={notification} onDismiss={() => onDismiss([notification.id])} />
				))}
			</div>
		</aside>
	);
}

function QuestionCard({ question, onAnswer }: { question: QuestionEvent; onAnswer: (answer: string) => void }) {
	const { text, detail, options, at, until } = question;
	return (
		<div className="question">
			<div className="from">
				⚠ system
				<time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()}>
					{shortTime(at)}
				</time>
			</div>
			<div className="text">{text}</div>
			{detail && <pre>{detail}</pre>}
			<div className="options">
				{options.map((option) => (
					<button key={option.id} onClick={() => onAnswer(option.id)}>
						{option.label}
					</button>
				))}
			</div>
			<div className="until">no answer by {shortTime(until)} counts as no</div>
		</div>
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
