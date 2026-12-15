'use strict';
// session-handover 0.3.2: `fresh-marker.js --handover <file>` arms only for the very HANDOVER.md that
// was written; argument order cannot drop the check, usage errors exit 2, a wrong file exits 3.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ARM = path.join(__dirname, '..', 'scripts', 'fresh-marker.js');
const fm = require('../scripts/fresh-marker.js');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'handover-args-'));
after(() => fs.rmSync(base, { recursive: true, force: true }));

let n = 0;
function sandbox() {
  const dir = path.join(base, `case-${++n}`);
  const repo = path.join(dir, 'repo');
  const other = path.join(dir, 'other');
  const tmp = path.join(dir, 'tmp');
  for (const d of [path.join(repo, '.git'), path.join(other, '.git'), tmp]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(repo, 'HANDOVER.md'), '# H\n');
  fs.writeFileSync(path.join(other, 'HANDOVER.md'), '# H\n');
  const env = { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp };
  return { repo, other, tmp, env };
}
const run = (env, cwd, ...args) => spawnSync(process.execPath, [ARM, ...args], { cwd, env, encoding: 'utf8' });
const markers = tmp => fs.readdirSync(tmp).filter(f => f.startsWith('claude-fresh-'));

test('--handover after the directory is still checked', () => {
  const { repo, other, tmp, env } = sandbox();
  const r = run(env, repo, other, '--handover', path.join(repo, 'HANDOVER.md'));
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.deepEqual(markers(tmp), []);
});

test('usage errors exit 2 and arm nothing', () => {
  const { repo, tmp, env } = sandbox();
  for (const args of [['--handover'], ['--handover', ''], ['--handover=x'], ['-x'], [repo, repo], ['--handover', 'a', '--handover', 'b']]) {
    const r = run(env, repo, ...args);
    assert.equal(r.status, 2, `${JSON.stringify(args)}: ${r.stderr}`);
  }
  assert.deepEqual(markers(tmp), []);
});

test('a HANDOVER.md that is a directory, or missing, is refused with its cause', () => {
  const { repo, tmp, env } = sandbox();
  fs.rmSync(path.join(repo, 'HANDOVER.md'));
  const missing = run(env, repo, '--handover', path.join(repo, 'HANDOVER.md'));
  assert.equal(missing.status, 3);
  assert.match(missing.stderr, /cannot be read \(ENOENT\)/);
  fs.mkdirSync(path.join(repo, 'HANDOVER.md'));
  const dir = run(env, repo, '--handover', path.join(repo, 'HANDOVER.md'));
  assert.equal(dir.status, 3);
  assert.match(dir.stderr, /is not a regular file/);
  assert.deepEqual(markers(tmp), []);
});

test('the matching file arms, in either argument order', () => {
  const { repo, tmp, env } = sandbox();
  assert.equal(run(env, repo, '--handover', 'HANDOVER.md').status, 0);
  assert.equal(markers(tmp).length, 1);
  assert.equal(run(env, base, repo, '--handover', path.join(repo, 'HANDOVER.md')).status, 0);
});

test('sameFile falls back to real paths where the file system reports no inode', t => {
  const { repo, other } = sandbox();
  const real = fs.statSync;
  t.after(() => { fs.statSync = real; });
  fs.statSync = (p, o) => {
    const s = real(p, o);
    if (!(o && o.bigint)) return s;
    return Object.assign(Object.create(Object.getPrototypeOf(s)), s, { ino: 0n });
  };
  const own = path.join(repo, 'HANDOVER.md');
  assert.equal(fm.sameFile(own, own), true);
  assert.equal(fm.sameFile(own, path.join(repo, '.', 'HANDOVER.md')), true);
  assert.equal(fm.sameFile(own, path.join(other, 'HANDOVER.md')), false);
});
