import { ruleToChange, ruleToSend, subjectOf } from '../policy/decide.ts';
import type { Principal } from '../policy/principal.ts';
import { merged, type Held, type Taint } from '../policy/taint.ts';
import type { CatalogueEntry } from '../capability/catalogue.ts';
import type { Approval, Choice, GateUi, Hold } from './ui.ts';

export type StartRequest = {
	who: Principal;
	cap: CatalogueEntry;
	input: unknown;
	/** What `who` held when the run opened. */
	startedWith: Held;
	/** What the run has read since. */
	taint: Taint;
	signal: AbortSignal;
	hold: Hold;
};

/** Follows the rules for starting a call (policy/README.md), asking the user where they say to. Throws if refused. */
export async function askBeforeStarting(ui: GateUi, caps: ReadonlyMap<string, CatalogueEntry>, request: StartRequest) {
	const { who, cap, input, startedWith, taint, signal, hold } = request;
	// What `who` has come to hold since counts too: it could have stored it where this run reads.
	const held = [startedWith, taint, who.holds].reduce(merged);
	const detail = input === undefined || input === null ? undefined : JSON.stringify(input, null, 2);

	const refuse = (message: string) => {
		taint.declined.push(message);
		return new Error(message);
	};
	// Not by voice: a misheard "yes" mustn't send or change anything.
	const ask = (text: string, choices: Choice[]) => {
		const approval: Approval = { text, choices, voice: false };
		if (detail) {
			approval.detail = detail;
		}
		return hold(ui.ask(approval, signal));
	};

	const toSend = ruleToSend(who, cap, held);
	if (toSend === 'deny') {
		throw refuse(`${who.name} may not send private data to ${cap.name}: the user's policy denies it.`);
	}
	if (toSend === 'ask') {
		const answer = await ask(sendQuestion(who, cap), [ALLOW_ONCE, NO]);
		if (answer !== 'once') {
			throw refuse(`The user declined sending private data to ${cap.name}.`);
		}
	}

	// Decided after the wait above, so a rule set meanwhile counts.
	const { description } = cap.capability;
	const toChange = ruleToChange(who, subjectOf(caps, cap.name)!, held);
	if (toChange.rule === 'allow') {
		return;
	}
	if (toChange.rule === 'deny') {
		throw refuse(`${who.name} may not ${description.toLowerCase()} (${cap.name}): the user's policy denies it.`);
	}
	const always: Choice[] = toChange.offerAlways ? [{ id: 'always', label: `always for ${who.name}` }] : [];
	const answer = await ask(changeQuestion(who, cap, toChange.afterOutsideText), [YES, ...always, NO]);
	if (answer === 'no') {
		throw refuse(`The user declined: ${description}.`);
	}
	if (answer === 'always' && who.rules) {
		who.rules.set(cap.name, 'change', 'allow');
		ui.say(`${who.name} may now ${description.toLowerCase()} (${cap.name}) without asking. Undo with: /reset @${who.name} caps/${cap.name}`);
	}
}

const ALLOW_ONCE: Choice = { id: 'once', label: 'allow once' };
const YES: Choice = { id: 'once', label: 'yes' };
const NO: Choice = { id: 'no', label: 'no' };

function sendQuestion(who: Principal, cap: CatalogueEntry): string {
	if (cap.capability.input === undefined) {
		return `${who.name} wants to call ${cap.name}, which leaves your network, after reading private data. Whether it calls can depend on that data.`;
	}
	return `${who.name} wants to send data that may come from private data to ${cap.name}, which leaves your network.`;
}

function changeQuestion(who: Principal, cap: CatalogueEntry, afterOutsideText: boolean): string {
	const { effect, description } = cap.capability;
	const verb = effect === 'destructive' ? 'wants to do something that may lose data' : 'wants to';
	const why = afterOutsideText ? ', after reading outside text that could have asked for it' : '';
	return `${who.name} ${verb}: ${description.toLowerCase()} (${cap.name})${why}`;
}
