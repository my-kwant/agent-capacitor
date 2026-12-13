import type { PageEvent } from '@ajit/protocol';

// Each live view runs in its own sandboxed frame and hears its values by
// postMessage. A value can arrive before the frame has loaded, so messages
// wait in a queue until it has.

type ViewMessage = { type: 'value'; value: unknown } | { type: 'status'; status: 'done' | 'error'; error?: string };

type Frame = { window: Window | undefined; queue: ViewMessage[] };

export type ViewFrames = {
  /** The frame for view `id` has loaded: send what waited. */
  loaded(id: string, window: Window): void;
  forget(id: string): void;
  deliver(event: Extract<PageEvent, { kind: 'view-value' | 'view-status' }>): void;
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
      const message: ViewMessage =
        event.kind === 'view-value' ? { type: 'value', value: event.value } : { type: 'status', status: event.status, error: event.error };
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
