// 0.11.0: `merge` skips its combined check (verify and suite) when the merged tree is the one the
// helper's own `verify` passed on, and runs it in any doubt. Every check appends a line to a log
// outside the repository, so the tests count real runs instead of trusting the evidence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { TOPIC, sandbox, task } from './helpers/git-sandbox.mjs';

const CHECK = 'echo verify >> "$CHECK_LOG" && test ! -e FAIL_VERIFY && test ! -e "$CHECK_LOG.fail"';

// A sandbox whose committed verify.cmd logs its runs. `ignore` adds lines to .gitignore, `files` more
// committed files. The ledger's setup logs as well.
function skipSandbox(t, { ignore = [], files = {}, ...opts } = {}) {
  const sb = sandbox(t, { setup: 'echo setup >> "$CHECK_LOG"', ...opts });
  const log = path.join(sb.tmp, 'checks.log');
  sb.env.CHECK_LOG = log;
  sb.write(sb.repo, '.claude/verify.cmd', CHECK + '\n');
  if (ignore.length) sb.write(sb.repo, '.gitignore', readFileSync(path.join(sb.repo, '.gitignore'), 'utf8') + ignore.join('\n') + '\n');
  for (const [rel, text] of Object.entries(files)) sb.write(sb.repo, rel, text);
  sb.git(sb.repo, 'add', '-A');
  sb.git(sb.repo, 'commit', '-q', '-m', 'log the checks');
  sb.git(sb.repo, 'push', '-q', 'origin', 'main');
  // The checks that ran since the last call.
  sb.checks = () => {
    const lines = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
    rmSync(log, { force: true });
    return lines;
  };
  sb.failChecks = on => (on ? writeFileSync(`${log}.fail`, '') : rmSync(`${log}.fail`, { force: true }));
  // worktree -> one commit -> verify -> verified, as the engine does it. `before` runs before the
  // commit's verify, `after` between verify and the status.
  sb.work = (id, { rel = `${id}.txt`, text = `${id}\n`, before = () => {}, after = () => {} } = {}) => {
    const w = sb.ok('worktree', id);
    sb.commit(w.worktree, rel, text, `${id}: work`);
    before(w.worktree);
    sb.ok('verify', id);
    after(w.worktree);
    sb.ok('status', id, 'verified', 'reviewed');
    sb.checks();
    return w.worktree;
  };
  sb.integration = sb.ok('prepare', 'run-one').integration;
  sb.checks();
  return sb;
}

const tree = (sb, ref) => sb.git(sb.repo, 'rev-parse', `${ref}^{tree}`);

function assertSkipped(sb, id, ran = ['setup']) {
  const m = sb.ok('merge', id);
  assert.deepEqual(sb.checks(), ran, 'only these commands ran in the merge');
  assert.equal(m.checkSkipped, true);
  const { status, evidence } = sb.taskOf(id);
  assert.equal(status, 'merged');
  const tip = sb.git(sb.repo, 'rev-parse', '--short', `task/${TOPIC}/${id}`);
  assert.ok(evidence.includes(`verify skipped (merged tree is that of ${tip}, which verify passed on)`), evidence);
  assert.equal(tree(sb, `task/${TOPIC}/integration`), tree(sb, `task/${TOPIC}/${id}`));
  assert.equal(sb.git(sb.integration, 'log', '-1', '--format=%s'), `merge ${id}: task ${id}`);
}

function assertChecked(sb, id, reason, ran = ['setup', 'verify']) {
  const m = sb.ok('merge', id);
  assert.deepEqual(sb.checks(), ran, 'the full check ran in the merge');
  assert.equal(m.checkSkipped, undefined);
  const { status, evidence } = sb.taskOf(id);
  assert.equal(status, 'merged');
  assert.ok(evidence.includes(`verify passed (not skipped: ${reason}`), `${reason} in: ${evidence}`);
}

// ---- the skip --------------------------------------------------------------------------------

test('a first task: the merge runs setup only, and says why', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')] });
  sb.work('T1');
  assert.deepEqual(Object.keys(sb.taskOf('T1').verifyPassed).sort(), ['command', 'commit']);
  assert.equal(sb.taskOf('T1').verifyPassed.commit, sb.sha(sb.repo, `task/${TOPIC}/T1`));
  assertSkipped(sb, 'T1');
  assert.match(sb.taskOf('T1').evidence, /checks: setup passed, verify skipped/);
});

test('a chain: every link is skipped', t => {
  const sb = skipSandbox(t, { tasks: [task('T1'), task('T2', [], ['T1']), task('T3', [], ['T2'])] });
  for (const id of ['T1', 'T2', 'T3']) {
    sb.work(id);
    assertSkipped(sb, id);
  }
});

test('a task on two combined prerequisites is skipped, its second prerequisite is not', t => {
  const sb = skipSandbox(t, { tasks: [task('T1'), task('T2'), task('T3', [], ['T1', 'T2'])] });
  sb.work('T1');
  sb.work('T2');
  assertSkipped(sb, 'T1');
  assertChecked(sb, 'T2', "the merged tree differs from the task's");
  sb.work('T3');
  assertSkipped(sb, 'T3');
});

test('a suite that is the verify command itself is skipped with it', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')], ledgerExtra: { suite: ` ${CHECK}\n` } });
  sb.work('T1');
  assertSkipped(sb, 'T1');
});

test('without a setup the skipped merge runs nothing', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')], setup: null });
  sb.work('T1');
  assertSkipped(sb, 'T1', []);
});

test('ignored entries both worktrees have do not stop the skip, a link next to a folder included', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')], ignore: ['node_modules', '*.log'] });
  sb.work('T1', {
    before: w => {
      sb.write(w, 'node_modules/a/index.js', 'a\n');
      sb.write(w, 'x.log', 'x\n');
    },
  });
  sb.write(sb.integration, 'x.log', 'y\n');
  sb.write(sb.integration, 'only-here.log', 'z\n');
  sb.write(sb.tmp, 'modules/b.js', 'b\n');
  symlinkSync(path.join(sb.tmp, 'modules'), path.join(sb.integration, 'node_modules'));
  assertSkipped(sb, 'T1');
});

// ---- setup still counts ------------------------------------------------------------------------

test('a failing setup still aborts a merge whose check would be skipped', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')], setup: 'test ! -e T1.txt' });
  const head = sb.sha(sb.integration, 'HEAD');
  sb.work('T1');
  const m = sb.run('merge', 'T1');
  assert.equal(m.ok, false);
  assert.match(m.error, /combined check failed after merging \(test ! -e T1\.txt, exit 1\); merge aborted/);
  assert.equal(sb.sha(sb.integration, 'HEAD'), head);
  assert.equal(sb.taskOf('T1').status, 'verified');
});

for (const [name, setup] of [
  ['changes a tracked file', 'echo changed >> README.md'],
  ['stages a change', 'echo changed >> README.md && git add README.md'],
]) {
  test(`a setup that ${name} means the full check`, t => {
    const sb = skipSandbox(t, { tasks: [task('T1')], setup: null });
    sb.work('T1');
    sb.writeLedger({ ...sb.ledger(), setup });
    assertChecked(sb, 'T1', name === 'stages a change' ? "the merged tree differs from the task's" : 'setup changed tracked files', ['verify']);
  });
}

// ---- no usable record ----------------------------------------------------------------------------

test('a task marked verified without a helper verify gets the full check, and a failing one aborts', t => {
  const sb = skipSandbox(t, { tasks: [task('T1'), task('T2')] });
  sb.complete('T1');
  assert.deepEqual(sb.checks(), ['setup', 'verify']);
  assert.match(sb.taskOf('T1').evidence, /verify passed \(not skipped: no verified commit on record\)/);

  const w = sb.ok('worktree', 'T2');
  sb.commit(w.worktree, 'FAIL_VERIFY', 'x\n');
  sb.ok('status', 'T2', 'verified', 'the implementer says it passed');
  const m = sb.run('merge', 'T2');
  assert.equal(m.ok, false);
  assert.match(m.error, /combined check failed after merging/);
});

test('a record from the inbox is dropped', t => {
  const sb = skipSandbox(t, { tasks: [] });
  writeFileSync(sb.inboxFile, JSON.stringify({ ...task('T1'), verifyPassed: { commit: 'a'.repeat(40), command: CHECK } }) + '\n');
  sb.ok('sync');
  assert.equal('verifyPassed' in sb.taskOf('T1'), false);
});

for (const [name, record] of [
  ['text', 'yes'],
  ['null', null],
  ['a list', []],
  ['a commit that is no hash', { commit: 'HEAD', command: CHECK }],
  ['no command', { commit: null }],
]) {
  test(`a malformed record (${name}) means the full check, not a failure`, t => {
    const sb = skipSandbox(t, { tasks: [task('T1')] });
    sb.work('T1');
    const L = sb.ledger();
    const tip = L.tasks[0].verifyPassed.commit;
    L.tasks[0].verifyPassed = record && record.commit === null ? { commit: tip } : record;
    sb.writeLedger(L);
    assertChecked(sb, 'T1', 'no verified commit on record');
  });
}

test('a commit after verify means the full check', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')] });
  sb.work('T1', { after: w => sb.commit(w, 'late.txt', 'late\n') });
  assertChecked(sb, 'T1', 'the branch moved after verify');
});

test('a failed verify removes the record of the same commit', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')] });
  sb.work('T1');
  sb.failChecks(true);
  assert.equal(sb.run('verify', 'T1').ok, false);
  assert.equal('verifyPassed' in sb.taskOf('T1'), false);
  sb.failChecks(false);
  sb.checks();
  assertChecked(sb, 'T1', 'no verified commit on record');
});

test('verify passes when the ledger cannot be written, and the merge runs the full check', { skip: process.getuid?.() === 0 || process.platform === 'win32' }, t => {
  const sb = skipSandbox(t, { tasks: [task('T1')] });
  const runs = path.dirname(sb.ledgerFile);
  const w = sb.ok('worktree', 'T1');
  sb.commit(w.worktree, 'a.txt', 'a\n');
  chmodSync(runs, 0o555);
  try {
    assert.equal(sb.ok('verify', 'T1').verify, 'passed');
    sb.failChecks(true);
    assert.match(sb.run('verify', 'T1').error, /verify\.cmd exited 1/, 'the check\'s own failure is what is reported');
    sb.failChecks(false);
  } finally {
    chmodSync(runs, 0o755);
  }
  sb.ok('status', 'T1', 'verified');
  sb.checks();
  assertChecked(sb, 'T1', 'no verified commit on record');
});

test('a check that leaves files behind passes without a record', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')] });
  sb.commit(sb.repo, '.claude/verify.cmd', `${CHECK} && echo x > left-behind.txt\n`);
  sb.git(sb.repo, 'push', '-q', 'origin', 'main');
  const w = sb.ok('worktree', 'T1');
  sb.commit(w.worktree, 'a.txt', 'a\n');
  assert.equal(sb.ok('verify', 'T1').verify, 'passed');
  assert.equal('verifyPassed' in sb.taskOf('T1'), false);
});

for (const flag of ['--skip-worktree', '--assume-unchanged']) {
  test(`a file hidden with ${flag} means no record`, t => {
    const sb = skipSandbox(t, { tasks: [task('T1')] });
    sb.work('T1', {
      before: w => {
        sb.git(w, 'update-index', flag, 'README.md');
        writeFileSync(path.join(w, 'README.md'), 'hidden change\n');
      },
    });
    assertChecked(sb, 'T1', 'no verified commit on record');
  });
}

test('a submodule means no record', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')] });
  sb.work('T1', {
    before: w => {
      mkdirSync(path.join(w, 'sub'));
      sb.git(w, 'update-index', '--add', '--cacheinfo', `160000,${sb.sha(w, 'HEAD')},sub`);
      sb.git(w, 'commit', '-q', '-m', 'add a submodule');
    },
  });
  assertChecked(sb, 'T1', 'no verified commit on record');
});

// ---- the merge would check something else ---------------------------------------------------------

test('another task merged first: the trees differ', t => {
  const sb = skipSandbox(t, { tasks: [task('T1'), task('T2')] });
  sb.work('T1');
  sb.work('T2');
  assertSkipped(sb, 'T1');
  assertChecked(sb, 'T2', "the merged tree differs from the task's");
});

test('a verify command that changed on the base means the full check with the new one', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')] });
  sb.work('T1');
  sb.commit(sb.repo, '.claude/verify.cmd', `${CHECK} && echo new >> "$CHECK_LOG"\n`);
  sb.git(sb.repo, 'push', '-q', 'origin', 'main');
  assertChecked(sb, 'T1', 'the verify command changed', ['setup', 'verify', 'new']);
});

test('a suite verify does not cover means the full check', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')], ledgerExtra: { suite: 'echo suite >> "$CHECK_LOG"' } });
  sb.work('T1');
  assertChecked(sb, 'T1', 'the suite is not part of verify', ['setup', 'verify', 'suite']);
});

// ---- the worktrees differ in what is not committed --------------------------------------------------

test('an ignored file only the task\'s worktree has means the full check, which finds the missing file', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')], ignore: ['*.local'] });
  sb.commit(sb.repo, '.claude/verify.cmd', `${CHECK} && test -e cfg/dev.local\n`);
  sb.git(sb.repo, 'push', '-q', 'origin', 'main');
  const w = sb.ok('worktree', 'T1');
  sb.commit(w.worktree, 'a.txt', 'a\n');
  sb.write(w.worktree, 'cfg/dev.local', 'secret\n');
  sb.ok('verify', 'T1');
  sb.ok('status', 'T1', 'verified');
  const m = sb.run('merge', 'T1');
  assert.equal(m.ok, false, JSON.stringify(m));
  assert.match(m.error, /combined check failed after merging/);

  sb.write(sb.integration, 'cfg/other.local', 'x\n');
  sb.commit(sb.repo, '.claude/verify.cmd', CHECK + '\n');
  sb.git(sb.repo, 'push', '-q', 'origin', 'main');
  sb.ok('verify', 'T1');
  sb.checks();
  assertChecked(sb, 'T1', "ignored files only in the task's worktree: cfg/dev.local");
});

test('a dependency file changed by this task or an earlier one means the full check, when there is a setup', t => {
  const files = { 'app/package.json': '{}\n' };
  const tasks = () => [task('T1'), task('T2', [], ['T1'])];
  const sb = skipSandbox(t, { tasks: tasks(), files });
  sb.work('T1', { rel: 'app/package.json', text: '{"a":1}\n' });
  assertChecked(sb, 'T1', 'dependencies changed in this run: app/package.json');
  sb.work('T2');
  assertChecked(sb, 'T2', 'dependencies changed in this run: app/package.json');

  const bare = skipSandbox(t, { tasks: tasks(), files, setup: null });
  bare.work('T1', { rel: 'app/package.json', text: '{"a":1}\n' });
  assertSkipped(bare, 'T1', []);
});

for (const [rel, counts] of [['requirements/dev.txt', true], ['Cargo.lock', true], ['docs/my-package.json', false], ['package.json/readme.md', false]]) {
  test(`${rel} ${counts ? 'counts' : 'does not count'} as a dependency file`, t => {
    const sb = skipSandbox(t, { tasks: [task('T1')] });
    sb.work('T1', { rel });
    if (counts) assertChecked(sb, 'T1', `dependencies changed in this run: ${rel}`);
    else assertSkipped(sb, 'T1');
  });
}

test('a task worktree that is gone means the full check', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')] });
  const w = sb.work('T1');
  sb.git(sb.repo, 'worktree', 'remove', w);
  assertChecked(sb, 'T1', "the task's worktree is gone");
});
