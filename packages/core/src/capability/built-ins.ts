import type { Capability } from './define.ts';
import notify from './built-in/notify.ts';

// Capabilities that come with a-jit. Every agent reaches them, whatever its groups.

/** Their group. A folder of this name in `caps/` is not loaded. */
export const BUILT_IN_GROUP = 'a-jit';

export const NOTIFY = `${BUILT_IN_GROUP}/notify`;

/** By name. Each is the default export of built-in/<name>.ts, which is where programs get its types. */
export const BUILT_INS: Record<string, Capability> = { notify: notify as unknown as Capability };
