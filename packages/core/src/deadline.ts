// A time limit that stops counting while it is paused, such as while the user
// is answering a question, and whose length can change while it runs.
//
// How it is organized:
//   1. `DeadlineState` is plain data: which phase the deadline is in, and how
//      much time it has left.
//   2. The pure functions below take a state and the current time and return
//      the next state. They never touch a timer, so each transition can be read
//      (and tested) on its own.
//   3. The `Deadline` class holds the current state and does the one side
//      effect: whenever a transition enters or leaves `counting`, it schedules
//      or cancels the timer that calls `onExpire`.
//
// The usual flow in Runtime.collect:
//   idle ──start──▶ counting ──pause──▶ paused ──resume──▶ counting ──timer──▶ finished
//                       └─────────────────── stop ───────────────────────────▶ finished
// `changeLimit` may happen in any phase but `finished`, and keeps the phase.

export type DeadlineState =
  | { kind: 'idle'; limitMs: number; remainingMs: number }
  | { kind: 'counting'; limitMs: number; remainingMs: number; countingSince: number }
  | { kind: 'paused'; limitMs: number; remainingMs: number; openPauses: number }
  | { kind: 'finished'; limitMs: number };

// ─── Transitions: pure, state in and state out ───────────────────────────────

export function initialState(limitMs: number): DeadlineState {
  return { kind: 'idle', limitMs, remainingMs: limitMs };
}

export function started(state: DeadlineState, now: number): DeadlineState {
  if (state.kind !== 'idle') {
    return state;
  }
  return { kind: 'counting', limitMs: state.limitMs, remainingMs: state.remainingMs, countingSince: now };
}

/** Pauses may overlap: each one adds to `openPauses`. */
export function paused(state: DeadlineState, now: number): DeadlineState {
  switch (state.kind) {
    case 'idle': {
      return { kind: 'paused', limitMs: state.limitMs, remainingMs: state.remainingMs, openPauses: 1 };
    }
    case 'counting': {
      const remainingMs = state.remainingMs - (now - state.countingSince);
      return { kind: 'paused', limitMs: state.limitMs, remainingMs, openPauses: 1 };
    }
    case 'paused': {
      return { ...state, openPauses: state.openPauses + 1 };
    }
    case 'finished': {
      return state;
    }
  }
}

/** Ends one pause. Counting starts again only when the last open pause ends. */
export function resumed(state: DeadlineState, now: number): DeadlineState {
  if (state.kind !== 'paused') {
    return state;
  }
  if (state.openPauses > 1) {
    return { ...state, openPauses: state.openPauses - 1 };
  }
  return { kind: 'counting', limitMs: state.limitMs, remainingMs: state.remainingMs, countingSince: now };
}

/** A new limit. Time already spent still counts against it. */
export function withLimit(state: DeadlineState, newLimitMs: number, now: number): DeadlineState {
  switch (state.kind) {
    case 'idle':
    case 'paused': {
      const remainingMs = state.remainingMs + (newLimitMs - state.limitMs);
      return { ...state, limitMs: newLimitMs, remainingMs };
    }
    case 'counting': {
      const elapsedMs = now - state.countingSince;
      const remainingMs = state.remainingMs - elapsedMs + (newLimitMs - state.limitMs);
      return { kind: 'counting', limitMs: newLimitMs, remainingMs, countingSince: now };
    }
    case 'finished': {
      return state;
    }
  }
}

/** How long is left at `now`; 0 once finished. */
export function remainingAt(state: DeadlineState, now: number): number {
  switch (state.kind) {
    case 'idle':
    case 'paused':
      return state.remainingMs;
    case 'counting':
      return state.remainingMs - (now - state.countingSince);
    case 'finished':
      return 0;
  }
}

export function finished(state: DeadlineState): DeadlineState {
  return { kind: 'finished', limitMs: state.limitMs };
}

// ─── The class: current state plus the timer ─────────────────────────────────

export class Deadline {
  private state: DeadlineState;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    limitMs: number,
    private readonly onExpire: () => void,
  ) {
    this.state = initialState(limitMs);
  }

  /** The limit it is running under now. */
  get limitMs(): number {
    return this.state.limitMs;
  }

  start() {
    this.moveTo(started(this.state, Date.now()));
  }

  /** Stops it for good. It will not expire after this. */
  stop() {
    this.moveTo(finished(this.state));
  }

  changeLimit(newLimitMs: number) {
    this.moveTo(withLimit(this.state, newLimitMs, Date.now()));
  }

  /** Leaves exactly `ms` from now, however much was left before. */
  leave(ms: number) {
    const now = Date.now();
    const limitMs = this.state.limitMs - remainingAt(this.state, now) + ms;
    this.moveTo(withLimit(this.state, limitMs, now));
  }

  /** Pauses the deadline until `waiting` settles. */
  async pauseWhile<T>(waiting: Promise<T>): Promise<T> {
    this.moveTo(paused(this.state, Date.now()));
    try {
      return await waiting;
    } finally {
      this.moveTo(resumed(this.state, Date.now()));
    }
  }

  /**
   * The only place the timer changes. Any transition out of `counting` cancels
   * it, and any transition into `counting` (including a new limit while
   * counting) schedules it for the time left.
   */
  private moveTo(next: DeadlineState) {
    const previous = this.state;
    this.state = next;

    if (previous.kind === 'counting') {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (next.kind === 'counting') {
      const delayMs = Math.max(0, next.remainingMs);
      this.timer = setTimeout(() => this.expire(), delayMs);
    }
  }

  private expire() {
    this.moveTo(finished(this.state));
    this.onExpire();
  }
}
