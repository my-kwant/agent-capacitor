import { createHash } from 'node:crypto';
import type { Agent } from '../agents/agents.ts';
import type { CatalogueEntry } from '../capability/catalogue.ts';
import { parseTarget, targetLabel } from '../capability/target.ts';
import type { Declassification } from '../policy/declassify.ts';
import { PROGRAM_NAME } from '../programs/imports.ts';
import { outputContract, type OutputContract } from '../programs/output-contract.ts';
import type { Bundle } from '../programs/programs.ts';
import { declaredOutput } from '../programs/sandbox/quickjs.ts';
import { transformInSandbox } from '../programs/transform.ts';
import { gather, type CollectResult, type Limit } from './collect.ts';
import { conversationReceiver } from './conversation-receiver.ts';
import { clearingDenied, declassifierReceiver, type Reduced } from './declassifier-receiver.ts';
import type { Gate } from './gate.ts';
import { askerFor } from './invoker.ts';
import { handOver } from './receiver.ts';

export type DeclassifyRequest = {
	/** "caps/<group>/<name>": a private capability that gives one value. */
	source: string;
	input?: unknown;
	/** One of the agent's programs. It gets the value, calls nothing, and declares its `output`. */
	program: string;
	limit?: Limit;
};

/** What the agent's conversation received. */
export type Declassified =
	| { kind: 'output'; output: unknown }
	/** Nothing private was read, or the agent may know how it went. */
	| { kind: 'refused'; reason: string }
	/** The same whether the user said no or something failed, so that failing can't tell a secret. */
	| { kind: 'withheld' };

const WITHHELD: Declassified = { kind: 'withheld' };

/** Runs a capability, has the agent's program reduce its value, and gives the agent the result if the user allows it. */
export async function declassify(gate: Gate, agent: Agent, request: DeclassifyRequest): Promise<Declassified> {
	const { conversation } = agent;
	const { ui } = gate;
	const before = conversation.holds;
	const ready = await prepare(gate, agent, request);
	if (!ready.ok) {
		return { kind: 'refused', reason: ready.reason };
	}
	const { cap, bundle, contract } = ready;
	const { program, source, input } = request;

	const run = await gather(gate.resolve(agent, agent, source), { who: conversation, input, maxValues: 1, limit: request.limit ?? 4000 });
	const failure = failureOf(run);
	if (failure !== undefined) {
		if (await conversation.takeIn(run.read)) {
			return { kind: 'refused', reason: failure };
		}
		ui.log(agent.name, `${source} failed`, failure);
		return WITHHELD;
	}

	const file = targetLabel(program);
	let output: unknown;
	try {
		const made = await transformInSandbox(bundle.script, run.values[0], (text) => ui.log(agent.name, `${file}: ${text.slice(0, 500)}`));
		output = contract.schema.parse(made);
	} catch (error) {
		ui.log(agent.name, `${file} failed on what ${source} gave`, errorText(error));
		return WITHHELD;
	}

	const declassification: Declassification = {
		source: cap.name,
		program,
		version: versionOf(bundle, contract, cap),
		input: JSON.stringify(input ?? null),
	};
	const reduced: Reduced = {
		output,
		declassification,
		contract,
		sources: bundle.sources,
		authored: bundle.labels,
		afterOutsideText: before.untrusted || bundle.labels.untrusted,
		choseInput: cap.capability.input !== undefined,
	};
	const asker = askerFor(conversation, ui);
	const clearing = await handOver(reduced, run.read, declassifierReceiver(agent), asker);
	if (clearing.kind === 'refused') {
		return WITHHELD;
	}
	const handed = await handOver(clearing.result.output, clearing.result.labels, conversationReceiver(agent), asker);
	if (handed.kind === 'refused') {
		return WITHHELD;
	}
	ui.show(`${file} of ${source}`, handed.result, agent.name);
	return { kind: 'output', output: handed.result };
}

type Ready =
	| { ok: true; cap: CatalogueEntry; bundle: Bundle & { ok: true }; contract: OutputContract }
	| { ok: false; reason: string };

const notReady = (reason: string): Ready => ({ ok: false, reason });

/** Everything that can be refused before private data is read, so the agent may be told why. */
async function prepare(gate: Gate, agent: Agent, { source, program }: DeclassifyRequest): Promise<Ready> {
	const target = parseTarget(source);
	const cap = target.kind === 'capability' && target.projection === undefined ? gate.capsFor(agent).find((each) => each.name === target.cap) : undefined;
	if (!cap) {
		return notReady(`"${source}" isn't a capability you have. Name one as "caps/<group>/<name>".`);
	}
	if (!cap.capability.sensitive) {
		return notReady(`${source} isn't private: run it with run_program.`);
	}
	if (cap.gives !== 'one') {
		return notReady(`${source} gives many values. Only one that gives a single value can be reduced.`);
	}
	if (!PROGRAM_NAME.test(program)) {
		return notReady(`"${program}" isn't a program's name.`);
	}
	const denied = clearingDenied(agent, cap.name, program);
	if (denied !== undefined) {
		return notReady(denied);
	}

	const file = targetLabel(program);
	if (agent.programs.isBroken(program) || (await agent.programs.read(program)) === undefined) {
		return notReady(`There is no ${file} that typechecks. Write it with write_program first.`);
	}
	const fit = await agent.programs.checkFit(source, program);
	if (!fit.ok) {
		return notReady(`${file} can't take what ${source} gives:\n${fit.errors}`);
	}
	const kept = await agent.programs.keep(program);
	if (!kept.ok || kept.kept.kind !== 'program') {
		return notReady(`${file} no longer builds. Save it again first.`);
	}
	const { bundle } = kept.kept;
	if (bundle.labels.sensitive) {
		return notReady(`${file} was written after reading private data, which its result would still carry. Write it again in a fresh conversation.`);
	}
	if (bundle.capabilities.length > 0) {
		return notReady(`${file} may only transform what it is given, so it can't call a capability or use its schemas as values. It may import one for its types, as in z.infer<typeof x.output>.`);
	}
	const declared = await declaredOutput(bundle.script).then((text) => outputContract(text), (error: unknown) => ({ ok: false as const, reason: errorText(error) }));
	if (!declared.ok) {
		return notReady(`${file} can't be used: ${declared.reason}`);
	}
	return { ok: true, cap, bundle, contract: declared.contract };
}

/** Changes with anything that could change what comes out: the program, its imports, or the schemas on either side. */
function versionOf(bundle: Bundle & { ok: true }, contract: OutputContract, cap: CatalogueEntry): string {
	const sources = Object.entries(bundle.sources).sort(([a], [b]) => (a < b ? -1 : 1));
	return createHash('sha256').update(JSON.stringify([sources, contract.source, cap.schemaSource])).digest('hex');
}

function failureOf({ ending, values, limit }: CollectResult): string | undefined {
	if (ending.kind === 'failed') {
		return errorText(ending.error);
	}
	if (values.length === 0) {
		return `It gave nothing within ${limit / 1000} s.`;
	}
	return undefined;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
