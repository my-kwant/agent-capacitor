import { action } from '@ajit/core/define';

// Something done, not read: it gives nothing back, so it declares no output.
export default action({
	description: 'Ring the door chime',
	external: false,
	run: async () => { },
});
