import type { PageEvent } from '@ajit/protocol';

// Each live view runs in its own sandboxed frame and hears its values, and
// what its own calls gave, by postMessage. A value can arrive before the frame has loaded, so messages
// wait in a queue until it has.

type ViewMessage =
	| { type: 'value'; value: unknown }
	| { type: 'status'; status: 'done' | 'error'; error?: string }
	/** A call's result: `id` is the number the view opened the call with. */
	| { type: 'call-value'; id: number; value: unknown }
	| { type: 'call-end'; id: number }
	| { type: 'call-error'; id: number; error: string };

/** The events that go to a view's frame and not into the log. */
export type FrameEvent = Extract<PageEvent, { kind: 'view-value' | 'view-status' | 'view-call-value' | 'view-call-end' | 'view-call-error' }>;

function messageFor(event: FrameEvent): ViewMessage {
	switch (event.kind) {
		case 'view-value':
			return { type: 'value', value: event.value };
		case 'view-status':
			return { type: 'status', status: event.status, error: event.error };
		case 'view-call-value':
			return { type: 'call-value', id: event.call, value: event.value };
		case 'view-call-end':
			return { type: 'call-end', id: event.call };
		case 'view-call-error':
			return { type: 'call-error', id: event.call, error: event.error };
	}
}

/** Whether an event is for a view's frame. */
export const isFrameEvent = (event: PageEvent): event is FrameEvent =>
	event.kind === 'view-value' || event.kind === 'view-status' || event.kind === 'view-call-value' || event.kind === 'view-call-end' || event.kind === 'view-call-error';

type Frame = { window: Window | undefined; queue: ViewMessage[] };

export type ViewFrames = {
	/** The frame for view `id` has loaded: send what waited. */
	loaded(id: string, window: Window): void;
	forget(id: string): void;
	deliver(event: FrameEvent): void;
};

export function createViewFrames(): ViewFrames {
	const frames = new Map<string, Frame>();
	const frameFor = (id: string): Frame => {
		let frame = frames.get(id);
		if (!frame) {
			frame = { window: undefined, queue: [] };
			frames.set(id, frame);
		}
		return frame;
	};

	return {
		loaded(id, window) {
			const frame = frameFor(id);
			frame.window = window;
			for (const message of frame.queue.splice(0)) {
				window.postMessage(message, '*');
			}
		},
		forget(id) {
			frames.delete(id);
		},
		deliver(event) {
			const message = messageFor(event);
			const frame = frameFor(event.id);
			if (frame.window) {
				frame.window.postMessage(message, '*');
			} else {
				// A view keeps its latest 200 values; so does the queue for one not yet loaded.
				frame.queue.push(message);
				if (frame.queue.length > 200) {
					frame.queue.shift();
				}
			}
		},
	};
}
