// When "now" is, for the model. Models don't know the date, and guess one from
// their training: a digest headed with the wrong day, "tomorrow" off by days.
//
// The date goes on each user message, not in the system prompt: the system
// prompt stays byte-identical every turn so the server keeps it cached, and
// the router already sends its per-turn context the same way.

export type Clock = { now(): Date; timeZone: string };

/** This machine's clock. AJIT_TIME_ZONE names the user's zone when the machine's differs, as in a container on UTC. */
export const systemClock: Clock = {
  now: () => new Date(),
  timeZone: process.env.AJIT_TIME_ZONE || Intl.DateTimeFormat().resolvedOptions().timeZone,
};

/** A clock stopped at one moment, for evals whose fixtures are dated. */
export function fixedClock(iso: string, timeZone: string): Clock {
  const moment = new Date(iso);
  return { now: () => moment, timeZone };
}

/** The user's message with the current date, time and zone on its first line. */
export function stamped(text: string, clock: Clock): string {
  const when = new Intl.DateTimeFormat('en-US', {
    timeZone: clock.timeZone,
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(clock.now());
  return `(Now: ${when}, ${clock.timeZone}.)\n${text}`;
}
