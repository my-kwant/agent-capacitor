import { z } from 'zod';
import { request } from '@ajit/core/define';
import { Door } from '../_types.ts';
import { notWired } from '../_wire.ts';

export default request({
	description: 'Unlock a door',
	effect: 'destructive', // never policy: a person presses the key every time
	external: false,
	input: z.object({ door: Door }),
	output: z.object({ door: Door, locked: z.boolean() }),
	run: async () => notWired('Home Assistant lock.unlock'),
});
