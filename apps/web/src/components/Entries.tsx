import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { Entry, QueuePlace } from '../log.ts';
import { sendViewCall } from '../api.ts';
import type { ViewFrames } from '../views.ts';
import { AgentText } from './AgentText.tsx';
import { JsonTree } from './JsonTree.tsx';

// One component per kind of log entry.

const COLORS = ['#6cb6ff', '#c792ea', '#57ab5a', '#e0af68', '#f47067', '#39c5cf', '#dcbdfb'];

/** Each agent keeps one colour, picked from its name. */
export const colorOf = (name: string) => COLORS[[...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % COLORS.length];

export function Line({ entry }: { entry: Extract<Entry, { kind: 'line' }> }) {
	const speaker = entry.who === 'user' ? 'user' : entry.who === 'system' ? 'system' : 'agent';
	return (
		<div className={`entry ${speaker}`}>
			<span className="who" style={speaker === 'agent' ? { color: colorOf(entry.who) } : undefined}>
				{speaker === 'user' ? 'root' : entry.who}
			</span>
			{speaker === 'agent' ? <AgentText text={entry.text} /> : <span className="text">{entry.text}</span>}
		</div>
	);
}

export function Note({ entry }: { entry: Extract<Entry, { kind: 'note' }> }) {
	return (
		<details className="note">
			<summary>
				{entry.who}: {entry.text}
			</summary>
			{entry.detail && <pre>{entry.detail}</pre>}
		</details>
	);
}

function Box({ title, right, className, onTitleClick, children }: {
	title: string;
	right?: ReactNode;
	className?: string;
	onTitleClick?: () => void;
	children: ReactNode;
}) {
	return (
		<div className={`box ${className ?? ''}`}>
			<div className="title" onClick={onTitleClick}>
				<span>{title}</span>
				{right}
			</div>
			{children}
		</div>
	);
}

/** Output shown as a tree. One an agent also read starts folded. */
export function JsonOutput({ entry }: { entry: Extract<Entry, { kind: 'json' }> }) {
	const [folded, setFolded] = useState(entry.collapsed);
	return (
		<Box
			title={entry.title}
			right={<span>{entry.collapsed ? 'show' : ''}</span>}
			className={folded ? 'collapsed' : ''}
			onTitleClick={entry.collapsed ? () => setFolded(!folded) : undefined}
		>
			<div className="json">
				<JsonTree value={entry.value} />
			</div>
		</Box>
	);
}

/** A live view in a sandboxed frame. It reports its height and what it calls; values and results reach it through `frames`. */
export function View({ entry, frames }: { entry: Extract<Entry, { kind: 'view' }>; frames: ViewFrames }) {
	const frame = useRef<HTMLIFrameElement>(null);
	const [height, setHeight] = useState(60);

	useEffect(() => {
		const onMessage = (message: MessageEvent) => {
			if (message.source !== frame.current?.contentWindow) {
				return;
			}
			const data = message.data;
			if (data?.type === 'height') {
				setHeight(Math.min(Number(data.height) || 60, 600));
			}
			// The frame has no network: what it calls goes through the page to the server, which asks the gate.
			if (data?.type === 'call-open' && typeof data.id === 'number' && typeof data.name === 'string') {
				void sendViewCall({ action: 'open', view: entry.id, call: data.id, name: data.name, input: data.input });
			}
			if (data?.type === 'call-close' && typeof data.id === 'number') {
				void sendViewCall({ action: 'close', view: entry.id, call: data.id });
			}
		};
		addEventListener('message', onMessage);
		return () => {
			removeEventListener('message', onMessage);
			frames.forget(entry.id);
		};
	}, [entry.id, frames]);

	const onLoad = () => {
		const window = frame.current?.contentWindow;
		if (window) {
			frames.loaded(entry.id, window);
		}
	};

	const state = entry.state;
	const label = state.kind === 'open' ? `● ${entry.id}` : state.kind === 'done' ? `○ ${entry.id}` : `✕ ${entry.id}`;
	const stateClass = state.kind === 'open' ? 'state' : state.kind === 'done' ? 'state ended' : 'state error';
	return (
		<Box
			title={`${entry.who} · ${entry.title}`}
			right={
				<span className={stateClass} title={state.kind === 'error' ? state.error : undefined}>
					{label}
				</span>
			}
		>
			<iframe ref={frame} sandbox="allow-scripts" srcDoc={entry.html} onLoad={onLoad} style={{ height: `${height}px` }} />
		</Box>
	);
}

export function Prompt({ entry, place, onAnswer }: {
	entry: Extract<Entry, { kind: 'prompt' }>;
	place: QueuePlace;
	onAnswer: (answer: string) => void;
}) {
	const { prompt, answer } = entry;
	const settled = answer !== undefined;
	const fromSystem = prompt.from === 'system';
	const classes = ['prompt', fromSystem ? '' : 'agent', settled ? 'done' : '', place.kind === 'waiting' ? 'waiting' : ''];
	return (
		<div className={classes.filter(Boolean).join(' ')}>
			<div className="head">
				{fromSystem ? '⚠ system' : `? ${prompt.from}`}  {prompt.text}
				{queueLabel(place) && <span className="queue">{queueLabel(place)}</span>}
			</div>
			{prompt.detail && <pre>{prompt.detail}</pre>}
			<div className="options">
				{prompt.options.length > 0 ? (
					prompt.options.map((option, i) => (
						<button
							key={option.id}
							className={answer === option.id ? 'chosen' : undefined}
							onClick={() => !settled && onAnswer(option.id)}
						>
							<span className="key">{i + 1}</span>
							{option.label}
						</button>
					))
				) : (
					<FreeAnswer answer={answer} onAnswer={onAnswer} />
				)}
			</div>
		</div>
	);
}

/** A prompt without options takes typed words. */
function FreeAnswer({ answer, onAnswer }: { answer: string | undefined; onAnswer: (answer: string) => void }) {
	const field = useRef<HTMLInputElement>(null);
	useEffect(() => field.current?.focus(), []);
	return (
		<input
			ref={field}
			placeholder="type an answer and press enter"
			disabled={answer !== undefined}
			value={answer}
			onKeyDown={(k) => {
				const text = k.currentTarget.value.trim();
				if (k.key === 'Enter' && text) {
					onAnswer(text);
				}
			}}
		/>
	);
}

function queueLabel(place: QueuePlace): string {
	switch (place.kind) {
		case 'answering':
			return `(answering · ${place.waiting} waiting)`;
		case 'waiting':
			return `(waiting ${place.place})`;
		case 'alone':
		case 'settled':
			return '';
	}
}
