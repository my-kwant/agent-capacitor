import { z } from 'zod';
import { request } from '@ajit/core/define';
import { Door } from '../_types.ts';
import { notWired } from '../_wire.ts';

// Locking and unlocking are separate capabilities because their labels differ:
// a label is only as precise as the capability it sits on. Locking can become
// policy; unlocking (home/unlock) always asks.

export default request({
	description: 'Lock a door',
	effect: 'mutating',
	external: false,
	input: z.object({ door: Door }),
	output: z.object({ door: Door, locked: z.boolean() }),
	run: async () => notWired('Home Assistant lock.lock'),
});
