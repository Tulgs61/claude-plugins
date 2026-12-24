// The engine when a helper's answer is lost or altered on the way, and what it passes on from the answers
// it does get: a lost answer is no failed work, and a landed merge is never reported as blocked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GOOD_REVIEW, runEngine, summaryOf } from './helpers/relay.mjs';

const task = (id, extra = {}) => ({
  id, title: `task ${id}`, acceptance: `acceptance ${id}`, proof: 'true', budget: '5 turns', files: [`src/${id}/**`], dependsOn: [], status: 'todo', ...extra,
});
const implementers = prompts => prompts.filter(p => /^TASK: /.test(p));
const outFile = prompt => prompt.match(/ops-detach\.js" (?:start|resume) "([^"]*)"/)[1];

test('a lost verify answer repeats the same detached verify and starts no implementer', async () => {
  const { result, prompts, opsCalls } = await runEngine([task('T1')], { relay: (op, n, line) => (op === 'verify' && n <= 3 ? null : line) });
  assert.deepEqual(result.results.map(r => r.status), ['merged']);
  assert.equal(implementers(prompts).length, 1);
  const verifies = opsCalls.filter(c => c.op === 'verify');
  assert.equal(verifies.length, 4);
  assert.equal(new Set(verifies.map(c => outFile(c.prompt))).size, 1, 'the repeat joins a verify that still runs');
  assert.match(verifies[3].prompt, /" resume "/, 'and keeps a result nobody fetched');
});

test('verify answers that stay lost block the task without another implementer', async () => {
  for (const relay of [(op, _n, line) => (op === 'verify' ? null : line), (op, _n, line) => (op === 'verify' ? line.replace('"tail":"ok"', '"tail":"okay"') : line)]) {
    const { result, prompts } = await runEngine([task('T1')], { relay });
    assert.deepEqual(result.results.map(r => r.status), ['blocked']);
    assert.match(result.results[0].note, /^verification gave no usable answer: /);
    assert.equal(implementers(prompts).length, 1);
  }
});

test('a restarted task whose first verify answer stays lost starts no implementer', async () => {
  const { result, prompts } = await runEngine([task('T1')], {
    answers: { worktree: id => ({ ok: true, worktree: `/tmp/wt-${id}`, branch: `task/t/${id}`, base: 'main', commits: 1, head: 'abc', reviewedHead: null }) },
    relay: (op, _n, line) => (op === 'verify' ? null : line),
  });
  assert.deepEqual(result.blocked, ['T1']);
  assert.equal(prompts.length, 0);
});

test('a merge that landed but whose answers were lost counts as merged, and its dependants start', async () => {
  const { result, opsLines } = await runEngine([task('T1'), task('T2', { dependsOn: ['T1'] })], {
    answers: { status: (id, status) => (id === 'T1' && status === 'blocked' ? { ok: false, error: 'T1 is merged', merged: true } : { ok: true, id, status }) },
    relay: (op, n, line) => (op === 'merge' && n <= 3 ? line.replace('def456', 'xyz456') : line),
  });
  assert.deepEqual(result.results.map(r => [r.id, r.status]), [['T1', 'merged'], ['T2', 'merged']], opsLines.join('\n'));
  assert.deepEqual(result.blocked, []);
  assert.equal(result.stopped, null);
});

test('warnings of prepare and sync reach the log and the result, each once', async () => {
  const records = [task('T1')];
  const { result, logs } = await runEngine(records, {
    answers: {
      prepare: () => ({ ok: true, start: 'abc123', integration: '/tmp/int', prs: false, tasks: records.map(summaryOf), warnings: ['git fetch origin failed: offline'] }),
      sync: () => ({ ok: true, tasks: [], warnings: ['1 inbox line was not carried over'] }),
    },
  });
  assert.deepEqual(result.warnings, ['git fetch origin failed: offline', '1 inbox line was not carried over']);
  assert.equal(logs.filter(l => l === 'warning: git fetch origin failed: offline').length, 1);
  assert.deepEqual((await runEngine(records)).result.warnings, []);
});

test('only the first implementer is told about unfinished work in the worktree', async () => {
  let reviews = 0;
  const { prompts } = await runEngine([task('T1')], {
    answers: { worktree: id => ({ ok: true, worktree: `/tmp/wt-${id}`, branch: `task/t/${id}`, base: 'main', dirty: true, commits: 0 }) },
    taskAgent: prompt => (/^TASK: /.test(prompt) ? 'done' : ++reviews === 1 ? { ...GOOD_REVIEW, verdict: 'rejected', acceptance_met: false, findings: [{ message: 'x' }] } : GOOD_REVIEW),
  });
  assert.deepEqual(implementers(prompts).map(p => /UNFINISHED WORK/.test(p)), [true, false]);
});
