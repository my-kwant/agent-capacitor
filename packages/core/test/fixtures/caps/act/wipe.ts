import { action } from '@ajit/core/define';

const state = ((globalThis as unknown as Record<string, { wiped: number }>).__wiped ??= { wiped: 0 });

// Loses data, so it asks every time, whatever was allowed ahead.
export default action({
	description: 'Wipe the box',
	effect: 'destructive',
	external: false,
	run: async () => {
		state.wiped++;
	},
});
