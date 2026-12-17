import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { firstValueFrom, toArray } from 'rxjs';
import { Agents, Gate, HEADLESS, Labels, NOBODY, Run, USER, handOver, loadCaps, type Approval, type Asker, type Receiver, type Verdict } from '../src/index.ts';

const CAPS = join(import.meta.dirname, 'fixtures', 'caps');
const homes = join(import.meta.dirname, '..', '..', '..', '.proto-home', `handover-test-${process.pid}`);
after(() => rm(homes, { recursive: true, force: true }));

const PRIVATE = Labels.of('secret/salary', { sensitive: true });
const QUESTION: Approval = { text: 'May it?', choices: [], voice: false };

/** Takes strings under `verdicts`, one check each, and remembers what it was handed. */
function receiverWith(...verdicts: Verdict[]) {
	const taken: { item: string; labels: Labels }[] = [];
	const receiver: Receiver<string, string> = {
		checks: verdicts.map((verdict) => () => verdict),
		receive: (item, labels) => {
			taken.push({ item, labels });
			return `took ${item}`;
		},
	};
	return { receiver, taken };
}

function answering(answer: string) {
	const asked: Approval[] = [];
	const said: string[] = [];
	const asker: Asker = { ask: async (question) => (asked.push(question), answer), say: (text) => void said.push(text) };
	return { asker, asked, said };
}

describe('handing something over', () => {
	test('the item and its labels arrive together', async () => {
		const { receiver, taken } = receiverWith({ rule: 'allow' });
		assert.deepEqual(await handOver('a', PRIVATE, receiver, NOBODY), { kind: 'accepted', result: 'took a' });
		assert.deepEqual(taken, [{ item: 'a', labels: PRIVATE }]);
	});

	test('refused, nothing arrives and the checks after it are not made', async () => {
		const { receiver, taken } = receiverWith({ rule: 'deny', refusal: 'first' }, { rule: 'ask', question: QUESTION, refusal: 'second' });
		const { asker, asked } = answering('once');
		assert.deepEqual(await handOver('a', PRIVATE, receiver, asker), { kind: 'refused', reason: 'first' });
		assert.equal(taken.length + asked.length, 0);
	});

	test('only an answer the question offered is a yes', async () => {
		for (const [answer, kind] of [['once', 'accepted'], ['no', 'refused'], ['always', 'refused'], ['', 'refused'], ['yes', 'refused']] as const) {
			const { receiver } = receiverWith({ rule: 'ask', question: QUESTION, refusal: 'declined' });
			assert.equal((await handOver('a', PRIVATE, receiver, answering(answer).asker)).kind, kind, `answered "${answer}"`);
		}
	});

	test('an "always" that can be kept is kept, and the user is told', async () => {
		let kept = 0;
		const { receiver } = receiverWith({ rule: 'ask', question: QUESTION, refusal: 'declined', always: () => (kept++, 'kept it') });
		const { asker, said } = answering('always');
		assert.equal((await handOver('a', PRIVATE, receiver, asker)).kind, 'accepted');
		assert.deepEqual([kept, said], [1, ['kept it']]);
	});

	test('a check is made after the one before is answered, so a rule set meanwhile counts', async () => {
		let denied = false;
		const receiver: Receiver<string, void> = {
			checks: [
				() => ({ rule: 'ask', question: QUESTION, refusal: 'declined' }),
				() => (denied ? { rule: 'deny', refusal: 'denied meanwhile' } : { rule: 'allow' }),
			],
			receive: () => assert.fail('it was handed over'),
		};
		const asker: Asker = { ...NOBODY, ask: async () => ((denied = true), 'once') };
		assert.deepEqual(await handOver('a', PRIVATE, receiver, asker), { kind: 'refused', reason: 'denied meanwhile' });
	});
});

describe('signals', async () => {
	const caps = await loadCaps(CAPS);
	const gate = new Gate(caps, HEADLESS);
	const agent = new Agents(caps, { caps: CAPS, homes }).create('signals', ['secret', 'act', 'live']);
	const signalsFrom = (name: string, run: Run) => firstValueFrom(gate.resolve(USER, agent, name).open(undefined, { run }).signals.pipe(toArray()));
	const save = async (name: string, source: string) => assert.ok((await agent.programs.save(name, source)).ok);

	test('each has what the run held by then, and so does the ending', async () => {
		await save('grows', `import salary from 'caps/secret/salary';\nexport default async function* () { yield 'before'; await salary(); yield 'after'; }`);
		const signals = await signalsFrom('grows', Run.startedBy(USER));
		assert.deepEqual(signals, [
			{ kind: 'value', value: 'before', labels: Labels.none },
			{ kind: 'value', value: 'after', labels: PRIVATE },
			{ kind: 'done', labels: PRIVATE },
		]);
	});

	test('what the run started with is on them too', async () => {
		await save('plain', `export default async () => 1;`);
		const outside = Labels.of('mail/search', { untrusted: true });
		const signals = await signalsFrom('plain', Run.startedBy({ ...USER, holds: outside }));
		assert.deepEqual(signals.map(({ labels }) => labels), [outside, outside]);
	});

	test('a failure is the last signal, labelled, and not an error', async () => {
		await save('throws', `import salary from 'caps/secret/salary';\nexport default async () => { await salary(); throw new Error('no'); };`);
		const signals = await signalsFrom('throws', Run.startedBy(USER));
		assert.equal(signals.length, 1);
		assert.equal(signals[0]!.kind, 'failed');
		assert.deepEqual(signals[0]!.labels, PRIVATE);
	});

	test('a capability the agent cannot reach fails the same way', async () => {
		const signals = await signalsFrom('caps/no/such', Run.startedBy(USER));
		assert.deepEqual(signals.map(({ kind }) => kind), ['failed']);
	});
});
