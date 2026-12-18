import type { AttachRequest, Declassified, Delivery } from '@ajit/core';
import type { AgentOperations, Detached, Extra, Refused } from './agent-api.ts';

// An agent's operations as tools: what each is called, what it takes, and how
// its result is worded. Every binding offers these, so an agent is told the
// same thing whatever it reaches a-jit through.

export type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> };

/** Offered to every agent. */
export const TOOLS: ToolSpec[] = [
	{
		name: 'write_program',
		description: 'Save a program in your home and typecheck it. Returns ok, or the type errors to fix.',
		parameters: {
			type: 'object',
			properties: {
				name: { type: 'string', description: 'Lowercase letters, digits and "-". Reusing a name replaces it.' },
				source: { type: 'string', description: 'The whole TypeScript file.' },
			},
			required: ['name', 'source'],
		},
	},
	{
		name: 'run_program',
		description:
			'Run a capability directly, as "caps/<group>/<name>", or one of your programs. Call it several times in one reply to gather data for several inputs or sources; the runs happen together. The user always sees the output. You get it only if your policy lets you read it; otherwise you get its schema. A stream is collected for a few seconds.',
		parameters: {
			type: 'object',
			properties: {
				name: { type: 'string', description: 'A program name, or a capability such as "caps/nas/telemetry".' },
				input: { description: 'Matches its input schema. Omit if it has none.' },
			},
			required: ['name'],
		},
	},
	{
		name: 'show_view',
		description:
			'Show the user a live view: a React component fed by one of your programs, or by a capability directly. It runs until that ends. You never see what it shows.',
		parameters: {
			type: 'object',
			properties: {
				program: { type: 'string', description: 'A program name, or a capability such as "caps/nas/telemetry".' },
				input: {},
				title: { type: 'string' },
				source: { type: 'string', description: 'TSX with a default-exported component.' },
			},
			required: ['program', 'title', 'source'],
		},
	},
];

/** Offered where the agent has something private it must ask about. */
export const DECLASSIFY_TOOL: ToolSpec = {
	name: 'declassify',
	description:
		'Ask the user to let you read what one of your programs makes of a private capability\'s output. The program gets the value as its input, calls nothing, and exports its "output" schema. Returns its result, or "withheld".',
	parameters: {
		type: 'object',
		properties: {
			source: { type: 'string', description: 'The private capability, such as "caps/nas/disks". It must give one value.' },
			input: { description: "The capability's input. Omit if it has none." },
			program: { type: 'string', description: 'The program that reduces it.' },
		},
		required: ['source', 'program'],
	},
};

/** Offered where programs can be attached. */
export const TRIGGER_TOOLS: ToolSpec[] = [
	{
		name: 'attach',
		description:
			'Keep something going after this conversation: each value the trigger gives starts a run of the program. The user approves it first. What the program returns is dropped, so it should notify or change something. It lasts until detached, or until a-jit restarts. Returns an id.',
		parameters: {
			type: 'object',
			properties: {
				trigger: { type: 'string', description: 'What says when: one of your programs that returns an Observable, or a stream such as "caps/nas/telemetry".' },
				input: { description: "The trigger's input. Omit if it has none." },
				program: { type: 'string', description: 'What to run: one of your programs that returns a promise, or a capability. It gets the value as its input, if it takes one.' },
				keep: {
					type: 'string',
					enum: ['none', 'all'],
					description: 'Values that arrive while a run is going: "none" (default) skips them, when only the latest matters; "all" queues them, when each one matters, such as each new email.',
				},
			},
			required: ['trigger', 'program'],
		},
	},
	{
		name: 'detach',
		description: 'Stop something you attached. Omit the id to list what you have attached.',
		parameters: {
			type: 'object',
			properties: { id: { type: 'string', description: 'From attach, such as "t1".' } },
		},
	},
];

/** The tools that go with what an agent is offered besides the first three. */
export function extraTools(extras: readonly Extra[]): ToolSpec[] {
	const tools: ToolSpec[] = [];
	if (extras.includes('declassify')) {
		tools.push(DECLASSIFY_TOOL);
	}
	if (extras.includes('triggers')) {
		tools.push(...TRIGGER_TOOLS);
	}
	return tools;
}

/** Makes one tool call for an agent, and words what came of it. Never throws. */
export async function callTool(operations: AgentOperations, name: string, args: Record<string, any>): Promise<unknown> {
	const { extras } = operations;
	switch (name) {
		case 'write_program':
			return checked(await operations.writeProgram(String(args.name ?? ''), String(args.source ?? '')));
		case 'run_program':
			return ran(await operations.run(String(args.name ?? ''), args.input), extras);
		case 'show_view': {
			const program = String(args.program ?? '');
			return checked(await operations.showView({ program, input: args.input, title: String(args.title ?? program), source: String(args.source ?? '') }));
		}
		case 'declassify':
			if (!extras.includes('declassify')) {
				return unknownTool(name);
			}
			return reduced(await operations.declassify({ source: String(args.source ?? ''), program: String(args.program ?? ''), input: args.input }));
		case 'attach': {
			const request = { trigger: String(args.trigger ?? ''), program: String(args.program ?? ''), keep: args.keep, input: args.input } as AttachRequest;
			return checked(await operations.attach(request));
		}
		case 'detach':
			return detached(operations.detach(args.id === undefined ? undefined : String(args.id)));
		default:
			return unknownTool(name);
	}
}

function unknownTool(name: string) {
	return { error: `Unknown tool "${name}".` };
}

function isRefused(result: object): result is Refused {
	return 'kind' in result && result.kind === 'refused';
}

/** A result that is already what the agent is told, unless the operation was refused. */
function checked<Result extends object>(result: Result | Refused): Result | { error: string } {
	return isRefused(result) ? { error: result.reason } : result;
}

/** What an agent's conversation received from a run, as a tool result. What it may receive was decided by then (`deliver`); this only chooses the words. */
function ran(delivery: Delivery | Refused, extras: readonly Extra[]) {
	switch (delivery.kind) {
		case 'refused':
			return { error: delivery.reason };
		case 'failed':
			return { error: delivery.error instanceof Error ? delivery.error.message : String(delivery.error) };
		case 'nothing-arrived':
			return { timedOut: true, error: `No value arrived within ${delivery.afterMs / 1000} s. It may be slow or stuck; nothing was read.` };
		case 'done':
			return { done: true };
		case 'withheld':
			return withheld(delivery.schema, delivery.instead, extras);
		case 'output':
			if (delivery.cutShortAfterMs !== undefined) {
				return { output: delivery.output, timedOut: true, note: `Stopped after ${delivery.cutShortAfterMs / 1000} s: these are the values so far.` };
			}
			return { output: delivery.output };
	}
}

/**
 * What the agent gets for a run it may not read, however the run ended. Built
 * only from what the program declares and imports, never from what happened,
 * so two withheld runs look the same. `instead`: projections of what it
 * imports that the agent may read.
 */
function withheld(schema: string | undefined, instead: string[], extras: readonly Extra[]) {
	const result: Record<string, unknown> = {
		withheld: true,
		reason: 'It read data you may not read. The user saw how it ended: its output, or its error.',
		schema: schema || 'None to show: its output is whatever your code returns.',
		next: `You cannot read this. To combine or reshape it anyway, write a program; to present it, use show_view.${extras.includes('declassify') ? ' If your answer needs part of it, reduce it to that with declassify.' : ''}`,
	};
	if (instead.length > 0) {
		result.instead = `You may read these projections of what it imports: ${instead.join(' ')}`;
	}
	return result;
}

function reduced(result: Declassified) {
	switch (result.kind) {
		case 'output':
			return { output: result.output };
		case 'refused':
			return { error: result.reason };
		case 'withheld':
			return { withheld: true, reason: 'You did not get the result. The user saw what happened.' };
	}
}

function detached(result: Detached | Refused) {
	switch (result.kind) {
		case 'refused':
			return { error: result.reason };
		case 'listed':
			return { attached: result.attached };
		case 'unknown':
			return { error: `You have nothing attached as "${result.id}".`, attached: result.attached };
		case 'detached':
			return { ok: true };
	}
}
