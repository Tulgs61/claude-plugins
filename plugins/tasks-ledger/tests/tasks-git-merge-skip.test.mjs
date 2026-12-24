// 0.11.0: `merge` skips its combined check (verify and suite) when the merged tree is the one the
// helper's own `verify` passed on, and runs it in any doubt. Every check appends a line to a log
// outside the repository, so the tests count real runs instead of trusting the evidence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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

const posix = { skip: process.platform === 'win32' };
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
  assert.deepEqual(Object.keys(sb.taskOf('T1').verifyPassed).sort(), ['command', 'commit', 'files']);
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
  ['a commit that is no hash', { commit: 'HEAD' }],
  ['no command', { command: undefined }],
  ['no files', { files: undefined }],
]) {
  test(`a malformed record (${name}) means the full check, not a failure`, t => {
    const sb = skipSandbox(t, { tasks: [task('T1')] });
    sb.work('T1');
    const L = sb.ledger();
    const whole = record !== null && typeof record === 'object' && !Array.isArray(record);
    L.tasks[0].verifyPassed = whole ? { ...L.tasks[0].verifyPassed, ...record } : record;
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
  assertChecked(sb, 'T1', "files differ from the task's worktree: cfg/dev.local");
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

for (const [rel, counts] of [
  ['requirements/prod/base.txt', true], ['requirements.in', true], ['constraints.txt', true], ['setup.py', true], ['.npmrc', true],
  ['patches/a+1.0.patch', true], ['lib/x.gemspec', true], ['gems.locked', true], ['go.work.sum', true], ['.yarnrc.yml', true], ['Cargo.lock', true],
  ['docs/my-package.json', false], ['package.json/readme.md', false],
]) {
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

// ---- differences git status does not show --------------------------------------------------------------

test('an empty folder only the task\'s worktree has means the full check', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')] });
  sb.work('T1', { before: w => mkdirSync(path.join(w, 'out')) });
  assertChecked(sb, 'T1', "files differ from the task's worktree: out");
});

test('an executable bit git does not record (core.fileMode false) means the full check', posix, t => {
  const sb = skipSandbox(t, { tasks: [task('T1')] });
  sb.git(sb.repo, 'config', 'core.fileMode', 'false');
  sb.work('T1', { before: w => chmodSync(path.join(w, 'T1.txt'), 0o755) });
  assertChecked(sb, 'T1', "files differ from the task's worktree: T1.txt");
});

test('line endings that differ from a fresh checkout mean the full check', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')], files: { '.gitattributes': '*.txt text eol=crlf\n' } });
  sb.work('T1');
  assertChecked(sb, 'T1', "files differ from the task's worktree: T1.txt");
});

test('content a clean filter strips means the full check', posix, t => {
  const sb = skipSandbox(t, { tasks: [task('T1')], files: { '.gitattributes': '*.nb filter=strip\n' } });
  sb.git(sb.repo, 'config', 'filter.strip.clean', 'grep -v OUTPUT');
  sb.work('T1', { rel: 'a.nb', text: 'code\nOUTPUT\n' });
  assertChecked(sb, 'T1', "files differ from the task's worktree: a.nb");
});

test('a file setup changes and hides from git means the full check', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')], setup: null });
  sb.work('T1');
  sb.writeLedger({ ...sb.ledger(), setup: 'git update-index --assume-unchanged README.md && echo hidden >> README.md' });
  assertChecked(sb, 'T1', "files differ from the task's worktree: README.md", ['verify']);
});

test('an ignored file and an ignored folder of the same name differ', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')], ignore: ['cache'] });
  sb.work('T1', { before: w => sb.write(w, 'cache', 'a file\n') });
  sb.write(sb.integration, 'cache/x', 'in a folder\n');
  assertChecked(sb, 'T1', "files differ from the task's worktree: cache");
});

test('an ignored file that verify saw and that is gone at the merge means the full check', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')], ignore: ['*.local'] });
  sb.work('T1', { before: w => sb.write(w, 'dev.local', 'x\n'), after: w => rmSync(path.join(w, 'dev.local')) });
  assertChecked(sb, 'T1', "the task's worktree changed after verify");
});

test('a file or folder only the integration worktree has means the full check, an ignored one does not', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')], setup: null, ignore: ['*.pyc'], files: { 'pkg/a.txt': 'a\n' } });
  sb.write(sb.integration, 'pkg/a.pyc', 'x\n');
  const w = sb.ok('worktree', 'T1').worktree;
  sb.git(w, 'rm', '-q', 'pkg/a.txt');
  sb.git(w, 'commit', '-q', '-m', 'drop pkg');
  assert.equal(existsSync(path.join(w, 'pkg')), false);
  sb.ok('verify', 'T1');
  sb.ok('status', 'T1', 'verified');
  sb.checks();
  assertChecked(sb, 'T1', 'files only in the integration worktree: pkg', ['verify']);

  const gen = skipSandbox(t, { tasks: [task('T1')], setup: null });
  gen.work('T1');
  gen.writeLedger({ ...gen.ledger(), setup: 'echo x > gen.txt' });
  assertChecked(gen, 'T1', 'files only in the integration worktree: gen.txt', ['verify']);
});

test('verify still passes when the worktree holds something it cannot read, and records nothing', posix, t => {
  const sb = skipSandbox(t, { tasks: [task('T1')] });
  const w = sb.ok('worktree', 'T1').worktree;
  sb.commit(w, 'a.txt', 'a\n');
  assert.equal(spawnSync('mkfifo', [path.join(w, 'pipe')]).status, 0);
  assert.equal(sb.git(w, 'status', '--porcelain', '--untracked-files=all'), '', 'git does not list a FIFO');
  assert.equal(sb.ok('verify', 'T1').verify, 'passed');
  assert.equal('verifyPassed' in sb.taskOf('T1'), false);
});

// ---- the run's start ---------------------------------------------------------------------------------------

test('a dependency change of this run still counts after the base took it in and the run was resumed', t => {
  const sb = skipSandbox(t, { tasks: [task('T1'), task('T2', [], ['T1'])], files: { 'package.json': '{}\n' } });
  const start = sb.sha(sb.repo, 'origin/main');
  assert.equal(sb.ledger().startCommit, start);
  sb.work('T1', { rel: 'package.json', text: '{"a":1}\n' });
  sb.ok('merge', 'T1');
  sb.ok('finish', 'stopped', 'later', 'run-one');
  sb.git(sb.repo, 'push', '-q', 'origin', `task/${TOPIC}/T1:main`);
  sb.ok('prepare', 'run-two');
  assert.equal(sb.ledger().startCommit, start, 'recorded once');
  sb.work('T2');
  assertChecked(sb, 'T2', 'dependencies changed in this run: package.json');
});

test('the start stays the first one when the base moves before anything is merged', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')] });
  const start = sb.ledger().startCommit;
  sb.ok('finish', 'stopped', 'later', 'run-one');
  sb.commit(sb.repo, 'package.json', '{}\n');
  sb.git(sb.repo, 'push', '-q', 'origin', 'main');
  sb.ok('prepare', 'run-two');
  assert.equal(sb.ledger().startCommit, start, 'not overwritten');
  sb.ok('finish', 'stopped', 'later', 'run-two');
  const { startCommit, ...without } = sb.ledger();
  sb.writeLedger(without);
  sb.ok('prepare', 'run-three');
  assert.equal(sb.ledger().startCommit, startCommit, 'the integration branch, not the moved base');
});

test('an integration branch with commits of its own gives no start', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')] });
  sb.ok('finish', 'stopped', 'later', 'run-one');
  sb.commit(sb.integration, 'package.json', '{}\n');
  const { startCommit, ...without } = sb.ledger();
  assert.ok(startCommit);
  sb.writeLedger(without);
  sb.ok('prepare', 'run-two');
  assert.equal('startCommit' in sb.ledger(), false);
});

test('a run whose start is not on record gets the full check, and a resume does not invent one', t => {
  const sb = skipSandbox(t, { tasks: [task('T1'), task('T2', [], ['T1'])] });
  sb.work('T1');
  sb.ok('merge', 'T1');
  sb.ok('finish', 'stopped', 'later', 'run-one');
  const { startCommit, ...older } = sb.ledger();
  assert.match(startCommit, /^[0-9a-f]{40}$/);
  sb.writeLedger(older);
  sb.git(sb.repo, 'push', '-q', 'origin', `task/${TOPIC}/integration:main`);
  sb.ok('prepare', 'run-two');
  assert.equal('startCommit' in sb.ledger(), false);
  sb.work('T2');
  assertChecked(sb, 'T2', "the run's start is not on record");
});

test('a git command that fails while comparing means the full check', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')] });
  sb.work('T1');
  sb.writeLedger({ ...sb.ledger(), startCommit: 'a'.repeat(40) });
  assertChecked(sb, 'T1', 'could not compare with the verified commit: git diff');
});

test('a verify command that makes a commit itself leaves no record', t => {
  const sb = skipSandbox(t, { tasks: [task('T1')] });
  sb.commit(sb.repo, '.claude/verify.cmd', `${CHECK} && git commit -q --allow-empty -m "by the check"\n`);
  sb.git(sb.repo, 'push', '-q', 'origin', 'main');
  const w = sb.ok('worktree', 'T1');
  sb.commit(w.worktree, 'a.txt', 'a\n');
  assert.equal(sb.ok('verify', 'T1').verify, 'passed');
  assert.equal('verifyPassed' in sb.taskOf('T1'), false);
});
