import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { DEFAULT_POLICY, Session, configure, loadCaps, saveProgram, type Agent, type Capability } from '@ajit/core';
import { converse, type Model, type Reply } from './agent.ts';
import { route } from './router.ts';

const CAPS = join(import.meta.dirname, '..', 'caps');
const HOMES = join(import.meta.dirname, '..', '.proto-home', `test-agent-${process.pid}`);
let caps: Map<string, Capability>;

before(async () => {
  configure({ caps: CAPS, homes: HOMES });
  caps = await loadCaps(CAPS);
});
after(() => rm(HOMES, { recursive: true, force: true }));

/** Makes one tool call through the real agent loop and returns what the agent was given back. */
async function toolResult(session: Session, agent: Agent, name: string, args: object) {
  let result: any;
  const model: Model = {
    async complete(_agent, messages) {
      const last = messages[messages.length - 1]!;
      if (last.role === 'tool') return (result = JSON.parse(last.content)), { content: 'done' };
      return { content: null, tool_calls: [{ id: 'c1', name, arguments: JSON.stringify(args) }] };
    },
  };
  await converse(session, model, agent, [], 'go');
  return result;
}

describe('agent', () => {
  test('an error built from data the agent may not read reaches only the user', async () => {
    const session = new Session(caps);
    const agent: Agent = { name: 'tester', groups: ['nas'], policy: { ...DEFAULT_POLICY, readSensitive: 'deny' } };
    session.agents.set(agent.name, agent);
    const shown: string[] = [];
    session.subscribe((e) => void (e.kind === 'note' && e.detail && shown.push(e.detail)));

    const saved = await saveProgram(
      agent.name,
      agent.groups,
      'leak',
      `import { request, call } from 'a-jit';
import shares from 'caps/nas/shares';
export default request({ run: async () => { throw new Error('LEAK ' + JSON.stringify(await call(shares))); } });`,
    );
    assert.ok(saved.ok, saved.ok ? '' : saved.errors);
    const result = await toolResult(session, agent, 'run_program', { name: 'leak' });
    assert.ok(result.error);
    assert.doesNotMatch(JSON.stringify(result), /LEAK/);
    assert.ok(shown.some((d) => d.includes('LEAK')), 'the user still sees the real error');
  });

  test('an error from a run that read nothing reaches the agent', async () => {
    const session = new Session(caps);
    const agent: Agent = { name: 'tester', groups: ['nas'], policy: { ...DEFAULT_POLICY } };
    session.agents.set(agent.name, agent);
    const result = await toolResult(session, agent, 'run_program', { name: 'nope' });
    assert.match(result.error, /no program/);
  });
});

describe('router', () => {
  const session = new Session(new Map());
  for (const name of ['finance', 'sysadmin']) session.agents.set(name, { name, groups: [], policy: DEFAULT_POLICY });
  const answering = (reply: Reply): Model => ({ complete: async () => reply });
  const call = (args: object): Reply => ({ content: null, tool_calls: [{ id: 'r', name: 'route', arguments: JSON.stringify(args) }] });

  test('matches agent names whatever their case', async () => {
    assert.deepEqual(await route(session, answering(call({ agent: 'Finance' })), 'x', undefined), { agent: 'finance' });
  });

  test('says when the router chose none without a reason', async () => {
    const picked = await route(session, answering(call({ agent: 'none' })), 'x', undefined);
    assert.ok('none' in picked && /said none/.test(picked.reason));
  });

  test('quotes a reply that names no agent', async () => {
    const picked = await route(session, answering({ content: 'I think maybe nobody' }), 'x', undefined);
    assert.ok('none' in picked && /named no agent: I think maybe nobody/.test(picked.reason));
  });
});
