import { ruleToChange, ruleToSend, subjectOf, type Subject } from '../policy/decide.ts';
import { isGranted } from '../policy/grants.ts';
import type { Principal } from '../policy/principal.ts';
import type { Labels } from '../policy/labels.ts';
import type { CatalogueEntry } from '../capability/catalogue.ts';
import type { Invoker } from './invoker.ts';
import type { Receiver, Verdict } from './receiver.ts';
import type { Approval, Choice } from './ui.ts';

export type CallRequest<Started> = {
	who: Invoker;
	cap: CatalogueEntry;
	/** Starts the call. Runs only once every check has passed. */
	start: () => Started;
};

/** A capability's input. Its checks are the rules for starting a call (policy/README.md): first sending, then changing. */
export function capabilityReceiver<Started>(caps: ReadonlyMap<string, CatalogueEntry>, request: CallRequest<Started>): Receiver<unknown, Started> {
	const { who, cap, start } = request;
	const subject = subjectOf(caps, cap.name)!;
	return {
		checks: [
			(input, labels) => maySend(who, cap, subject, input, labels),
			(input, labels) => mayChange(who, cap, subject, input, labels),
		],
		receive: start,
	};
}

function maySend(who: Invoker, cap: CatalogueEntry, subject: Subject, input: unknown, labels: Labels): Verdict {
	const rule = ruleToSend(who, cap, labels);
	if (rule === 'allow') {
		return { rule };
	}
	if (rule === 'deny') {
		return { rule, refusal: `${who.name} may not send private data to ${cap.name}: the user's policy denies it.` };
	}
	if (isGranted(who.grants, subject, 'send', labels)) {
		return { rule: 'allow' };
	}
	const question = questionAbout(input, sendQuestion(who, cap), [ALLOW_ONCE, NO]);
	return { rule, question, refusal: `The user declined sending private data to ${cap.name}.` };
}

function mayChange(who: Invoker, cap: CatalogueEntry, subject: Subject, input: unknown, labels: Labels): Verdict {
	const { description } = cap.capability;
	const { rule, afterOutsideText, offerAlways } = ruleToChange(who, subject, labels);
	if (rule === 'allow') {
		return { rule };
	}
	if (rule === 'deny') {
		return { rule, refusal: `${who.name} may not ${description.toLowerCase()} (${cap.name}): the user's policy denies it.` };
	}
	if (isGranted(who.grants, subject, 'change', labels)) {
		return { rule: 'allow' };
	}
	const refusal = `The user declined: ${description}.`;
	const text = changeQuestion(who, cap, afterOutsideText);
	const { rules } = who;
	if (!offerAlways || !rules) {
		return { rule, question: questionAbout(input, text, [YES, NO]), refusal };
	}
	const question = questionAbout(input, text, [YES, { id: 'always', label: `always for ${who.name}` }, NO]);
	const always = () => {
		rules.set(cap.name, 'change', 'allow');
		return `${who.name} may now ${description.toLowerCase()} (${cap.name}) without asking. Undo with: /reset @${who.name} caps/${cap.name}`;
	};
	return { rule, question, refusal, always };
}

/** Shows the input with the question. Not by voice: a misheard "yes" mustn't send or change anything. */
function questionAbout(input: unknown, text: string, choices: Choice[]): Approval {
	const question: Approval = { text, choices, voice: false };
	if (input !== undefined && input !== null) {
		question.detail = JSON.stringify(input, null, 2);
	}
	return question;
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
