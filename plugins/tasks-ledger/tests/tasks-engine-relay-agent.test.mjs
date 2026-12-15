// The relay agent type and the verify limit: helper calls run on the Bash-only `tasks-ledger:relay`
// agent unless the ledger or the args choose another type (`default` = the plain workflow subagent),
// an unknown type falls back to the plain subagent for the rest of the run without using up an
// attempt, and at most `verifyParallel` verify calls run at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runEngine } from './helpers/relay.mjs';

const task = (id, files = [`src/${id}/**`]) => ({
  id,
  title: `task ${id}`,
  acceptance: `acceptance ${id}`,
  proof: 'true',
  budget: '5 turns',
  files,
  dependsOn: [],
  status: 'todo',
});
const prepareWith = (records, extra) => () => ({
  ok: true,
  start: 'abc123',
  integration: '/tmp/int',
  prs: false,
  tasks: records.map(r => ({ id: r.id, status: r.status, dependsOn: r.dependsOn, files: r.files })),
  ...extra,
});
const typesOf = opsCalls => [...new Set(opsCalls.map(c => c.options.agentType))];

test('helper calls use the relay agent by default', async () => {
  const { result, opsCalls } = await runEngine([task('T1')]);
  assert.equal(result.stopped, null);
  assert.deepEqual(typesOf(opsCalls), ['tasks-ledger:relay']);
});

test('the ledger agents.relay applies after prepare; default selects the plain subagent', async () => {
  const records = [task('T1')];
  const custom = await runEngine(records, { answers: { prepare: prepareWith(records, { agents: { relay: 'my:relay' } }) } });
  assert.equal(custom.opsCalls[0].options.agentType, 'tasks-ledger:relay', 'prepare runs before the ledger is read');
  assert.deepEqual(typesOf(custom.opsCalls.slice(1)), ['my:relay']);

  const plain = await runEngine(records, { answers: { prepare: prepareWith(records, { agents: { relay: 'default' } }) } });
  assert.deepEqual(typesOf(plain.opsCalls.slice(1)), [undefined]);
  assert.equal(plain.result.stopped, null);
});

test('args.relayAgent wins over the ledger, from the first call', async () => {
  const records = [task('T1')];
  const { opsCalls } = await runEngine(records, {
    extraArgs: { relayAgent: 'default' },
    answers: { prepare: prepareWith(records, { agents: { relay: 'my:relay' } }) },
  });
  assert.deepEqual(typesOf(opsCalls), [undefined]);
});

test('an invalid relay agent name in the args is refused before any call', async () => {
  await assert.rejects(runEngine([task('T1')], { extraArgs: { relayAgent: 'bad name' } }), /args\.relayAgent must match/);
});

test('an unknown relay type falls back to the plain subagent for the whole run, without using up an attempt', async () => {
  let refused = 0;
  const { result, opsCalls, logs } = await runEngine([task('T1')], {
    opsGate: options => {
      if (options.agentType === 'tasks-ledger:relay') {
        refused++;
        throw new Error("agent({agentType}): agent type 'tasks-ledger:relay' not found. Available agents: general-purpose");
      }
    },
  });
  assert.equal(result.stopped, null, logs.join('\n'));
  assert.equal(refused, 1, 'the relay type is tried once');
  assert.deepEqual(typesOf(opsCalls), [undefined]);
  const prepares = opsCalls.filter(c => c.op === 'prepare');
  assert.equal(prepares.length, 1, 'the fallback repeats the attempt instead of counting it');
  assert.deepEqual([prepares[0].options.model, prepares[0].options.effort], ['haiku', 'low']);
  assert.equal(logs.filter(l => /relay agent tasks-ledger:relay is not available/.test(l)).length, 1);
});

test('a ledger relay type is not used again after a fallback', async () => {
  const records = [task('T1')];
  const { result, opsCalls } = await runEngine(records, {
    answers: { prepare: prepareWith(records, { agents: { relay: 'my:relay' } }) },
    opsGate: options => {
      if (options.agentType !== undefined) throw new Error(`agent type '${options.agentType}' not found`);
    },
  });
  assert.equal(result.stopped, null);
  assert.deepEqual(typesOf(opsCalls), [undefined]);
});

test('a custom relay type keeps the model of its own definition; the plugin relay gets haiku, then sonnet', async () => {
  const records = [task('T1')];
  const { opsCalls } = await runEngine(records, { answers: { prepare: prepareWith(records, { agents: { relay: 'my:relay' } }) } });
  for (const c of opsCalls.slice(1)) assert.deepEqual([c.options.model, c.options.effort], [undefined, undefined], c.op);
  assert.deepEqual([opsCalls[0].options.model, opsCalls[0].options.effort], ['haiku', 'low']);
});

test('a ledger relay type skipped after the fallback is named in the log', async () => {
  const records = [task('T1')];
  const { logs } = await runEngine(records, {
    answers: { prepare: prepareWith(records, { agents: { relay: 'my:relay' } }) },
    opsGate: options => {
      if (options.agentType !== undefined) throw new Error(`agent type '${options.agentType}' not found`);
    },
  });
  assert.equal(logs.filter(l => /relay agent my:relay is ignored after the fallback/.test(l)).length, 1, logs.join('\n'));
});

test('a long op whose first relay gives no answer is answered by the second attempt', async () => {
  const { result, opsCalls } = await runEngine([task('T1')], {
    relay: (op, n, line) => (op === 'verify' && n === 1 ? '' : line),
  });
  assert.equal(result.stopped, null);
  assert.equal(opsCalls.filter(c => c.op === 'verify').length, 2);
  assert.deepEqual(result.results.map(r => r.status), ['merged']);
});

test('other relay errors are failed attempts, not a fallback', async () => {
  let calls = 0;
  const { result, opsCalls } = await runEngine([task('T1')], {
    opsGate: () => {
      if (++calls <= 3) throw new Error('rate limited');
    },
  });
  assert.match(String(result.stopped), /prepare failed: no answer from the helper after 3 attempts/);
  assert.deepEqual(typesOf(opsCalls), []);
});

async function peakVerifies(extra) {
  const records = [task('T1'), task('T2'), task('T3')];
  let now = 0;
  let peak = 0;
  const answers = {
    verify: async () => {
      now++;
      peak = Math.max(peak, now);
      await new Promise(resolve => setTimeout(resolve, 5));
      now--;
      return { ok: true, tail: 'ok' };
    },
  };
  if (extra) answers.prepare = prepareWith(records, extra);
  const { result } = await runEngine(records, { answers });
  assert.equal(result.stopped, null);
  assert.deepEqual(result.results.map(r => r.status), ['merged', 'merged', 'merged']);
  return peak;
}

test('without verifyParallel at most one verify runs at once', async () => {
  assert.equal(await peakVerifies(null), 1);
});

test('verifyParallel 2 lets two verifies run together, never three', async () => {
  assert.equal(await peakVerifies({ verifyParallel: 2 }), 2);
});

test('red control: verifyParallel 3 lets all three run together, so the count sees concurrency', async () => {
  assert.equal(await peakVerifies({ verifyParallel: 3 }), 3);
});
