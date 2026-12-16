import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { HEADLESS, Gate, USER, capabilityRefText, collect, Run, Taint, loadCaps, parseCapabilityRef, parseTarget, targetLabel, withoutCapsPrefix, type Approval } from '../src/index.ts';

// The small pure pieces the gate and the sinks are built from: how things are
// named, what a read puts on a run, and what the user answers as a principal.

const caps = await loadCaps(join(import.meta.dirname, 'fixtures', 'caps'));

describe('names', () => {
	test('a capability and a projection of it read and write the same way', () => {
		assert.deepEqual(parseCapabilityRef('secret/shares'), { cap: 'secret/shares' });
		assert.deepEqual(parseCapabilityRef('secret/shares#total'), { cap: 'secret/shares', projection: 'total' });
		for (const text of ['secret/shares', 'secret/shares#total']) {
			assert.equal(capabilityRefText(parseCapabilityRef(text)), text);
		}
	});

	test('a target is a capability only with the "caps/" prefix', () => {
		assert.deepEqual(parseTarget('caps/secret/shares#total'), { kind: 'capability', cap: 'secret/shares', projection: 'total' });
		assert.deepEqual(parseTarget('shares'), { kind: 'program', name: 'shares' });
		assert.equal(withoutCapsPrefix('secret/shares'), undefined);
		assert.equal(targetLabel('caps/secret/shares'), 'caps/secret/shares');
		assert.equal(targetLabel('shares'), '~/shares.ts');
	});
});

describe('what a read puts on a run', () => {
	const shares = caps.get('secret/shares')!;

	test('a private capability labels the run, and a projection marked not sensitive does not', () => {
		assert.deepEqual([...Taint.ofRead(shares, { cap: 'secret/shares' }).labels], ['sensitive']);
		assert.deepEqual([...Taint.ofRead(shares, { cap: 'secret/shares', projection: 'total' }).labels], []);
	});

	test('a read is recorded as its own source', () => {
		const run = Run.startedBy(USER);
		run.add(Taint.ofRead(shares, { cap: 'secret/shares', projection: 'total' }));
		assert.deepEqual(run.read, new Taint([], ['secret/shares#total']));
		run.add(Taint.ofRead(shares, { cap: 'secret/shares' }));
		assert.deepEqual(run.read, new Taint(['sensitive'], ['secret/shares#total', 'secret/shares']));
	});

	test('combining two taints keeps what both hold and changes neither', () => {
		const first = Taint.ofRead(shares, { cap: 'secret/shares' });
		const both = first.plus(new Taint(['untrusted'], ['mail/search']));
		assert.deepEqual(both, new Taint(['sensitive', 'untrusted'], ['secret/shares', 'mail/search']));
		assert.deepEqual(first, new Taint(['sensitive'], ['secret/shares']));
		assert.ok(both.covers(first));
		assert.ok(!first.covers(both));
	});

	test('a run holds what its starter held then, apart from what it reads', () => {
		const starter = { ...USER, taint: new Taint(['untrusted'], ['mail/search']) };
		const run = Run.startedBy(starter);
		starter.taint = Taint.none;
		run.add(Taint.ofRead(shares, { cap: 'secret/shares' }));
		assert.deepEqual(run.read, new Taint(['sensitive'], ['secret/shares']));
		assert.deepEqual(run.taint, new Taint(['untrusted', 'sensitive'], ['mail/search', 'secret/shares']));
	});
});

describe('the user as a principal', () => {
	test('reaches every capability, reads anything, and holds nothing', () => {
		assert.ok([...caps.values()].every((cap) => USER.reaches(cap)));
		assert.equal(USER.ruleFor('secret/salary', 'read'), 'allow');
		assert.equal(USER.taint.labels.size, 0);
	});

	test('is asked before a change, and never offered "always": it has nowhere to keep one', async () => {
		const prompts: Approval[] = [];
		const gate = new Gate(caps, { ...HEADLESS, ask: async (approval) => (prompts.push(approval), 'once') });
		const run = await collect(gate, { who: USER, name: 'caps/act/restart' });
		assert.equal(run.ending.kind, 'complete');
		assert.equal(prompts.length, 1);
		assert.match(prompts[0]!.text, /^root wants to/);
		assert.deepEqual(prompts[0]!.choices.map((choice) => choice.id), ['once', 'no']);
	});

	test('a program needs the agent whose home it is in', async () => {
		const run = await collect(new Gate(caps, HEADLESS), { who: USER, name: 'some-program' });
		assert.match(String(run.ending.kind === 'failed' && run.ending.error), /no agent's home was given/);
	});
});
