import { action } from '@ajit/core/define';

// An action with nothing said about its effect: it changes something, so it asks.
export default action({
	description: 'Ring the door chime',
	external: false,
	run: async () => { },
});
