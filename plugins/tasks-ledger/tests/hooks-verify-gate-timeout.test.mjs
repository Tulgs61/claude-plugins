// Test for rev 10 amendment 3 of verify-gate.js: on the time limit the whole process group of the check
// is ended, SIGTERM first and SIGKILL 5 seconds later. POSIX only. The group kill runs through the
// gate's own startVerifyCommand with a 1.5 s limit, in a child process (the gate installs process-wide
// fail-open handlers), so the test takes seconds instead of the real 3 minutes; the real limit and
// grace are pinned against the hook timeout separately.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withConsentStore } from './helpers/verify-consent.mjs';

const GATE = join(dirname(fileURLToPath(import.meta.url)), '..', 'hooks', 'verify-gate.js');
const POSIX = process.platform !== 'win32';

const root = mkdtempSync(join(tmpdir(), 'tasks-ledger-hooks-timeout-rev10-'));
after(() => rmSync(root, { recursive: true, force: true }));
const hookTmp = join(root, 'tmp');
mkdirSync(hookTmp);
// Rev 10 amendment 12: a fresh consent store, so the checks these tests run can be approved.
const env = withConsentStore({ ...process.env, TMPDIR: hookTmp, TEMP: hookTmp, TMP: hookTmp }, root);


function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Waits until no process with the given pid is left (a killed orphan is reaped asynchronously).
function gone(pid) {
  const deadline = Date.now() + 5000;
  while (alive(pid)) {
    if (Date.now() > deadline) return false;
    execFileSync('sleep', ['0.1']);
  }
  return true;
}

const SHORT_MS = 1500;

test('amendment 3: the timeout ends grandchildren too, with SIGKILL for one that ignores SIGTERM', { skip: !POSIX }, () => {
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  // Neither grandchild nor the foreground sleep holds the output pipes, so only a group kill ends them.
  const command = [
    'sleep 600 >/dev/null 2>&1 &',
    'echo $! > plain.pid',
    'bash -c \'trap "" TERM; exec sleep 600\' >/dev/null 2>&1 &',
    'echo $! > stubborn.pid',
    'echo timeout-check-started >&2',
    'sleep 600 >/dev/null 2>&1',
  ].join('\n');
  const driver = `
    const gate = require(${JSON.stringify(GATE)});
    gate.startVerifyCommand('bash', process.argv[1], process.cwd(), ${SHORT_MS}).then(r => {
      process.stdout.write(JSON.stringify({ reason: r.reason, started: r.started, output: String(r.output || '') }));
    });
  `;
  const started = Date.now();
  const r = spawnSync(process.execPath, ['-e', driver, command], { cwd: repo, env, encoding: 'utf8', timeout: 60000 });
  const elapsed = Date.now() - started;
  const pids = ['plain', 'stubborn'].map(n => Number(readFileSync(join(repo, `${n}.pid`), 'utf8')));
  const left = pids.filter(pid => !gone(pid));
  for (const pid of left) process.kill(pid, 'SIGKILL');

  assert.equal(r.status, 0, r.stderr);
  const result = JSON.parse(r.stdout);
  assert.equal(result.started, true);
  assert.equal(result.reason, 'timeout');
  assert.match(result.output, /timeout-check-started/);
  assert.deepEqual(left, [], 'grandchildren still alive');
  // SIGKILL comes after the 5 s grace period for the one that ignores SIGTERM.
  assert.ok(elapsed >= SHORT_MS + 5000 && elapsed < SHORT_MS + 20000, `elapsed ${elapsed} ms`);
});

test('amendment 3: the real limit plus the grace period stays below the hook timeout', () => {
  const gate = spawnSync(
    process.execPath, ['-e', `const g = require(${JSON.stringify(GATE)}); process.stdout.write(JSON.stringify({ t: g.TIMEOUT_MS, g: g.GRACE_MS }))`],
    { env, encoding: 'utf8' },
  );
  const { t, g } = JSON.parse(gate.stdout);
  assert.equal(t, 180000, 'the check gets 3 minutes');
  assert.equal(g, 5000);
  const hooks = JSON.parse(readFileSync(join(dirname(GATE), 'hooks.json'), 'utf8'));
  const stop = hooks.hooks.Stop.flatMap(e => e.hooks).find(h => /verify-gate/.test(JSON.stringify(h)));
  assert.ok(stop && stop.timeout * 1000 > t + g, `hook timeout ${stop && stop.timeout} s`);
});
