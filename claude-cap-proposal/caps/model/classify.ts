import { z } from 'zod';
import { request } from '@ajit/core/define';
import { notWired } from '../_wire.ts';

// The quarantined model: no tools, no conversation, and an answer that can
// only be one of the labels the program chose. Text from the web or an email
// can try to inject an instruction, but the most it can do is pick the wrong
// label. Use this instead of letting the agent read untrusted text.

export default request({
	description: 'Sort a piece of text into one of the given labels, using a local model with no tools',
	external: false,
	input: z.object({
		text: z.string().max(20_000),
		question: z.string().max(300).describe('What to decide, such as "Is this about an earnings surprise?"'),
		labels: z.array(z.string()).min(2).max(12),
	}),
	output: z.object({
		label: z.string().describe('Always one of the given labels'),
		confidence: z.number().min(0).max(1),
	}),
	run: async () => notWired('a local model with constrained (grammar) decoding over the labels'),
});
