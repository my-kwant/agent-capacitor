// Whether a capability is an agent's only way out.

/**
 * `contained`: a loop of a-jit's own drives it, so it reaches nothing but
 * capabilities, and every rule holds for what it has read.
 *
 * `open`: a harness somewhere else drives it. It may have a shell, a browser
 * or other servers, so what it reads can go anywhere, and it may have read
 * anything before it came. What it is never given still can't leave; what it
 * is given, the rules about sending can only advise on.
 */
export type Containment = { kind: 'contained' } | { kind: 'open' };

export const CONTAINED: Containment = { kind: 'contained' };
export const OPEN: Containment = { kind: 'open' };
