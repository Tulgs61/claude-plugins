// The ledger's `verifyParallel` (how many tasks run the verify command at once) and `agents.relay`:
// prepare reports both, and an invalid value fails before the lock is taken.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { sandbox, task } from './helpers/git-sandbox.mjs';

test('prepare answers verifyParallel 1 when the ledger has none', t => {
  const sb = sandbox(t, { tasks: [task('T1')] });
  assert.equal(sb.ok('prepare', 'run-one').verifyParallel, 1);
});

test('prepare answers the ledger\'s verifyParallel', t => {
  const sb = sandbox(t, { tasks: [task('T1')], ledgerExtra: { verifyParallel: 2 } });
  assert.equal(sb.ok('prepare', 'run-one').verifyParallel, 2);
});

test('an invalid verifyParallel fails prepare before the lock is taken', t => {
  for (const value of [0, 17, 1.5, '2']) {
    const sb = sandbox(t, { tasks: [task('T1')], ledgerExtra: { verifyParallel: value } });
    const r = sb.run('prepare', 'run-one');
    assert.equal(r.ok, false, JSON.stringify(value));
    assert.match(r.error, /invalid verifyParallel/);
    assert.equal(existsSync(sb.lockFile), false, 'no lock was taken');
  }
});

test('prepare reports agents.relay and refuses an unknown agent role', t => {
  const agents = { relay: 'default', reviewer: 'strict_reviewer-2' };
  assert.deepEqual(sandbox(t, { tasks: [task('T1')], ledgerExtra: { agents } }).ok('prepare', 'run-one').agents, agents);
  const bad = sandbox(t, { tasks: [task('T1')], ledgerExtra: { agents: { relayer: 'x' } } }).run('prepare', 'run-one');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /invalid agents in the ledger: expected an object with optional implementer, reviewer, relay/);
});
