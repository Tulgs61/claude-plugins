#!/usr/bin/env node
// tasks-git: every repository, worktree and ledger mutation of a tasks run.
// Usage: node tasks-git.js <command> <ledger> [args...]
// Prints exactly one JSON line and exits 0, failures included.
'use strict';

const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TASK_KEYS = [
  'acceptance', 'base', 'branch', 'budget', 'constraints', 'dependsOn', 'evidence',
  'files', 'id', 'needsAcceptance', 'pr', 'proof', 'status', 'title', 'worktree',
];
// The fields of the full record of one task (`task`) and of the short listing of every task. The
// listing stays small: long relayed answers are the ones that get shortened.
const RECORD_LISTS = ['constraints', 'dependsOn', 'files'];
const RECORD_SCALARS = ['acceptance', 'base', 'branch', 'budget', 'id', 'model', 'pr', 'proof', 'reviewModel', 'status', 'title', 'worktree'];
const SUMMARY_LISTS = ['dependsOn', 'files'];
const SUMMARY_SCALARS = ['base', 'branch', 'id', 'pr', 'status', 'worktree'];
const ID_RE = /^T[0-9]+$/;
// The models a task may name for its implementer (`model`) and reviewer (`reviewModel`).
const TASK_MODELS = ['haiku', 'sonnet', 'opus'];
const INBOX_ID_RE = /^T[0-9]{1,9}$/;
const TOPIC_RE = /^[a-z0-9][a-z0-9-]*$/;
const RUN_ID_RE = /^[A-Za-z0-9-]{4,64}$/;
const AGENT_NAME_RE = /^[A-Za-z0-9:_-]{1,64}$/;
const AGENT_ROLES = ['implementer', 'reviewer', 'relay'];
const SETTABLE = ['blocked', 'done', 'in_progress', 'todo', 'verified'];
const RUN_STATUSES = ['finished', 'paused', 'running', 'stopped'];
const LOCK_TTL_MS = 6 * 60 * 60 * 1000;
const GUARD_ABANDON_MS = 10 * 60 * 1000;
const GUARD_WAIT_MAX_MS = 30 * 1000;
const TAKEOVER_SETTLE_MS = 1500;
const DEFAULT_CHECK_TIMEOUT_MIN = 30;
const FETCH_TIMEOUT_MS = 60 * 1000;
const EVIDENCE_MAX = 4000;
const MAX_FILE_BYTES = 32 * 1024 * 1024;
const OPEN_NOFOLLOW = fs.constants.O_NOFOLLOW || 0;
const OPEN_NONBLOCK = fs.constants.O_NONBLOCK || 0;
const OPEN_CREATE_NEW = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | OPEN_NOFOLLOW;
const TAIL_MAX = 2000;
const JOINED_LINE_TRIES = 64;
const PERMANENT_BRANCHES = ['main', 'master', 'develop', 'trunk'];
const COMMIT_RE = /^[0-9a-f]{40,64}$/;
// What the common package managers install from: manifests, lock files, their settings and patches, in
// any folder of the repository.
const DEPENDENCY_FILE_RE = new RegExp(`(?:^|/)(?:${[
  'package\\.(?:json5?|yaml)', 'package-lock\\.json', 'npm-shrinkwrap\\.json', '\\.npmrc', 'patches/.+',
  'yarn\\.lock', '\\.yarnrc(?:\\.yml)?', '\\.yarn/.+', 'pnpm-lock\\.yaml', 'pnpm-workspace\\.yaml', '\\.pnpmfile\\.c?js', 'bun\\.lockb?', 'bunfig\\.toml',
  '(?:requirements|constraints)[^/]*\\.(?:txt|in)', 'requirements/.+\\.(?:txt|in)', 'pyproject\\.toml', 'setup\\.(?:py|cfg)', 'poetry\\.(?:lock|toml)', 'uv\\.(?:lock|toml)', 'Pipfile(?:\\.lock)?',
  'Cargo\\.(?:toml|lock)', 'go\\.(?:mod|sum|work|work\\.sum)', 'Gemfile(?:\\.lock)?', 'gems\\.(?:rb|locked)', '[^/]+\\.gemspec', 'composer\\.(?:json|lock)',
].join('|')})$`, 'i');
// How many tasks the engine runs at once: the ledger's `maxParallel`, else the default.
const DEFAULT_PARALLEL = 3;
const MAX_PARALLEL = 16;
// How many tasks run the verify command at once: the ledger's `verifyParallel`, else the default.
const DEFAULT_VERIFY_PARALLEL = 1;

// BEGIN glob-overlap
// Conservative overlap test for `files` globs. Each pattern is reduced to its literal prefix (the
// segments before the first one holding a glob character); two patterns are disjoint only when
// those prefixes disagree at a position where both have a segment. A false "overlap" is
// acceptable, a false "disjoint" is not. A pattern holding `..` anywhere overlaps everything.
function globLiteralPrefix(pattern) {
  const text = String(pattern == null ? '' : pattern)
    .toLowerCase()
    .replace(/\\/g, '/');
  if (text.includes('..')) return null;
  const segments = text.split('/').filter(s => s !== '' && s !== '.');
  const prefix = [];
  for (const s of segments) {
    if (/[*?[\]{}()]/.test(s) || s.startsWith('!')) break;
    prefix.push(s);
  }
  return prefix;
}

function globsOverlap(a, b) {
  const pa = globLiteralPrefix(a);
  const pb = globLiteralPrefix(b);
  if (pa === null || pb === null) return true;
  const n = Math.min(pa.length, pb.length);
  for (let i = 0; i < n; i++) if (pa[i] !== pb[i]) return false;
  return true;
}

function globListsOverlap(as, bs) {
  if (!Array.isArray(as) || !Array.isArray(bs)) return false;
  return as.some(a => bs.some(b => globsOverlap(a, b)));
}
// END glob-overlap

// BEGIN relay-check
// The check every answer line carries, so a relayed copy that was shortened or changed is detected.
// `len` is the length (UTF-16 units) of the canonical text of the payload, JSON.stringify of the
// answer without its check fields; `sum` is the FNV-1a 32-bit hash of that text's UTF-16LE bytes, as
// eight lowercase hex digits. JSON.stringify(JSON.parse(line)) reproduces the canonical text, so the
// check holds for any copy that parses to the same keys and values in the same order. Pure JS: no
// node:crypto, which the workflow runtime may lack. `len` and `sum` are never payload keys.
function relaySum(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    h = Math.imul(h ^ (unit & 0xff), 0x01000193);
    h = Math.imul(h ^ (unit >>> 8), 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function relayCheck(payload) {
  const canonical = JSON.stringify(payload);
  return { len: canonical.length, sum: relaySum(canonical) };
}
// END relay-check

// ---- answers -----------------------------------------------------------------------------------

class Failure extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.extra = extra;
  }
}

const fail = (message, extra) => {
  throw new Failure(message, extra);
};

function tail(text) {
  const s = String(text || '').trimEnd();
  return s.length > TAIL_MAX ? s.slice(-TAIL_MAX) : s;
}

// ---- processes ---------------------------------------------------------------------------------

function run(program, args, cwd, opts = {}) {
  const r = spawnSync(program, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...opts,
  });
  return {
    status: r.status,
    signal: r.signal,
    error: r.error,
    stdout: r.stdout || '',
    stderr: r.stderr || '',
  };
}

function git(cwd, ...args) {
  return run('git', args, cwd);
}

// Runs git and returns trimmed stdout, failing with git's stderr otherwise.
function gitOk(cwd, ...args) {
  const r = git(cwd, ...args);
  if (r.status !== 0) fail(`git ${args.join(' ')} failed: ${(r.stderr || r.stdout || String(r.error || '')).trim()}`);
  return r.stdout.trim();
}

function refExists(cwd, ref) {
  return git(cwd, 'rev-parse', '--verify', '--quiet', ref).status === 0;
}

function hasBranch(cwd, branch) {
  return refExists(cwd, `refs/heads/${branch}`);
}

function exitCode(r) {
  if (r.status !== null && r.status !== undefined) return r.status;
  if (r.error && r.error.code === 'ETIMEDOUT') return 'timeout';
  return r.signal ? `signal ${r.signal}` : 'unknown';
}

// Runs a shell check in bash inside `cwd`. bash is found as the verify gate finds it (findProgram of
// verify-consent.js): by absolute path on PATH, never from the checkout's own directories and never the
// WSL launcher in System32; on Windows Git for Windows' bash when no other is on PATH.
function shellCheck(L, command, cwd) {
  const minutes = Number(L.checkTimeoutMin) > 0 ? Number(L.checkTimeoutMin) : DEFAULT_CHECK_TIMEOUT_MIN;
  const { findProgram, untrustedDirs } = require(path.join(__dirname, 'verify-consent.js'));
  const bash = findProgram('bash', untrustedDirs(cwd));
  if (bash === null) return { ok: false, code: 'no bash', tail: 'bash was not found on PATH (the WSL launcher in System32 and the checkout\'s own directories do not count)' };
  const r = run(bash, ['-c', command], cwd, { timeout: Math.max(1, Math.round(minutes * 60 * 1000)) });
  const output = r.stdout + r.stderr + (r.error && r.error.code === 'ETIMEDOUT' ? `\n(timed out after ${minutes} min)` : '');
  return { ok: r.status === 0, code: exitCode(r), tail: tail(output) };
}

// Parses `git worktree list --porcelain` into [{ path, branch }].
function worktrees(root) {
  const out = gitOk(root, 'worktree', 'list', '--porcelain');
  const list = [];
  let cur = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) {
      cur = { path: line.slice('worktree '.length), branch: null };
      list.push(cur);
    } else if (cur && line.startsWith('branch refs/heads/')) {
      cur.branch = line.slice('branch refs/heads/'.length);
    }
  }
  return list;
}

// The real path of `p`, or for a path that does not exist that of its nearest existing parent with
// the rest appended, so a missing worktree compares like an existing one.
function realOrSelf(p) {
  let head = path.resolve(p);
  const rest = [];
  for (;;) {
    try {
      // The native call also expands Windows 8.3 short names (DOCUME~1), which git lists by long name.
      let real;
      try {
        real = fs.realpathSync.native(head);
      } catch {
        real = fs.realpathSync(head);
      }
      return path.join(real, ...rest);
    } catch {
      const up = path.dirname(head);
      if (up === head) return path.resolve(p);
      rest.unshift(path.basename(head));
      head = up;
    }
  }
}

const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

// Before `git worktree add` of `branch` (null for a detached one) at `target`: drops the registration
// of a worktree whose directory is missing and that would make the add fail, because it is registered
// at `target` or holds `branch`. Nothing else is touched. A blanket `git worktree prune` would also drop
// every other worktree whose directory cannot be seen right now, such as one on an unmounted volume,
// and with it git's record that its branch is checked out there. A locked registration stays: git
// refuses to remove it without a second --force, and the add then fails with git's own message.
function dropStaleRegistration(root, target, branch) {
  const want = realOrSelf(target);
  for (const w of worktrees(root).slice(1)) {
    if (fs.existsSync(w.path)) continue;
    if (!samePath(realOrSelf(w.path), want) && !(branch && w.branch === branch)) continue;
    git(root, 'worktree', 'remove', '--force', w.path);
  }
}

function worktreeOfBranch(root, branch) {
  const w = worktrees(root).find(x => x.branch === branch && fs.existsSync(x.path));
  return w ? w.path : null;
}

// ---- ledger ------------------------------------------------------------------------------------

// Writes `text` to a temporary file next to `file` and renames it over `file`. The temporary file has
// an unpredictable name and is created exclusively without following a link, so anything already at
// that name fails the write (EEXIST) and is left alone. A failed write removes a temporary file it
// created before it fails, so none is left behind.
function writeAtomic(file, text) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(8).toString('hex')}`;
  let foreign = false;
  try {
    try {
      fs.writeFileSync(tmp, text, { flag: OPEN_CREATE_NEW });
    } catch (e) {
      // Something that was already there is not this write's file.
      foreign = errCode(e) === 'EEXIST';
      throw e;
    }
    fs.renameSync(tmp, file);
  } catch (e) {
    try {
      if (!foreign) fs.rmSync(tmp, { force: true });
    } catch {
      // The original error is what the caller needs to see.
    }
    throw e;
  }
}

// Writes ctx.L and returns the text written.
function persistLedger(ctx) {
  const text = JSON.stringify(ctx.L, null, 2) + '\n';
  writeAtomic(ctx.ledgerFile, text);
  return text;
}

// Checks what lstat or fstat reports for a ledger, lock or inbox file: a regular file of at most
// MAX_FILE_BYTES that, with `own`, belongs to this user.
function checkFileStat(st, file, what, own) {
  if (st.isSymbolicLink()) fail(`${what} ${file} is a symbolic link; refusing it`);
  if (!st.isFile()) fail(`${what} ${file} is not a regular file; refusing it`);
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  if (own && uid !== null && st.uid !== uid) fail(`${what} ${file} is owned by uid ${st.uid}, not by this user (uid ${uid}); refusing it`);
  if (st.size > MAX_FILE_BYTES) fail(`${what} ${file} is larger than ${MAX_FILE_BYTES} bytes; refusing it`);
}

// Reads a ledger, lock or inbox file through one open file: it is opened without following a
// symlink and without blocking on a FIFO, its type, owner (with `own`) and size are checked on the
// open file, and the content is read from it, so a swap between check and read changes nothing.
// Returns { content, st } with the checked stat, or null when the file does not exist. When the open
// fails with a permission error, the path is examined without following links: another user's file
// or one that is no regular file is refused as unsafe, and an own regular file gives the open error.
// Other open and read errors are thrown as they are.
function openCheckedFile(file, what, { own = true, encoding } = {}) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | OPEN_NOFOLLOW | OPEN_NONBLOCK);
  } catch (e) {
    if (errCode(e) === 'ENOENT') return null;
    if (errCode(e) === 'ELOOP' || errCode(e) === 'EMLINK') fail(`${what} ${file} is a symbolic link; refusing it`);
    if (errCode(e) === 'EACCES' || errCode(e) === 'EPERM') {
      const st = lstatOrNull(file);
      if (st) checkFileStat(st, file, what, true);
    }
    throw e;
  }
  try {
    const st = fs.fstatSync(fd);
    checkFileStat(st, file, what, own);
    return { content: fs.readFileSync(fd, encoding), st };
  } finally {
    fs.closeSync(fd);
  }
}

function readCheckedFile(file, what, opts) {
  const r = openCheckedFile(file, what, opts);
  return r === null ? null : r.content;
}

// Reads and validates the ledger. `ledgerBytes` are the raw bytes, so a restore writes back exactly
// what was read.
function readLedgerFile(ledgerFile) {
  let L;
  let ledgerBytes;
  try {
    ledgerBytes = readCheckedFile(ledgerFile, 'ledger');
    if (ledgerBytes === null) fail(`cannot read ledger ${ledgerFile}: no such file`);
    L = JSON.parse(ledgerBytes.toString('utf8'));
  } catch (e) {
    if (e instanceof Failure) throw e;
    fail(`cannot read ledger ${ledgerFile}: ${e.message}`);
  }
  validateLedger(L);
  return { L, ledgerBytes };
}

// Re-reads the ledger, applies `change` to that fresh copy and writes it. The caller holds the lock
// guard, so no write undoes a change another command made in between. Returns what `change` returns.
function updateLedgerGuarded(ctx, change) {
  Object.assign(ctx, readLedgerFile(ctx.ledgerFile));
  const result = change(ctx.L);
  persistLedger(ctx);
  return result;
}

const updateLedger = (ctx, change) => withLockGuard(ctx, () => updateLedgerGuarded(ctx, change));

// The ledger's run-level agent overrides, or null when it has none.
function agentsOf(L) {
  if (L.agents === undefined || L.agents === null) return null;
  const a = L.agents;
  const valid = a && typeof a === 'object' && !Array.isArray(a)
    && Object.keys(a).every(k => AGENT_ROLES.includes(k) && typeof a[k] === 'string' && AGENT_NAME_RE.test(a[k]));
  if (!valid) fail(`invalid agents in the ledger: expected an object with optional ${AGENT_ROLES.join(', ')} matching ${AGENT_NAME_RE}`);
  return a;
}

function validateLedger(L) {
  if (!L || typeof L !== 'object' || Array.isArray(L)) fail('cannot read ledger: not a JSON object');
  if (L.tasks === undefined) L.tasks = [];
  if (!Array.isArray(L.tasks)) fail('cannot read ledger: tasks is not an array');
  if (typeof L.topic !== 'string' || !TOPIC_RE.test(L.topic)) fail(`unsafe ledger topic ${JSON.stringify(L.topic)}: must match ${TOPIC_RE}`);
  if (L.baseBranch === undefined || L.baseBranch === null) L.baseBranch = 'main';
  if (typeof L.baseBranch !== 'string' || L.baseBranch === '' || L.baseBranch.startsWith('-') || /[\s:]/.test(L.baseBranch)) {
    fail(`unsafe ledger baseBranch ${JSON.stringify(L.baseBranch)}`);
  }
  if (L.maxParallel !== undefined && !(Number.isInteger(L.maxParallel) && L.maxParallel >= 1 && L.maxParallel <= MAX_PARALLEL)) {
    fail(`invalid maxParallel ${JSON.stringify(L.maxParallel)}: expected an integer from 1 to ${MAX_PARALLEL}`);
  }
  if (L.verifyParallel !== undefined && !(Number.isInteger(L.verifyParallel) && L.verifyParallel >= 1 && L.verifyParallel <= MAX_PARALLEL)) {
    fail(`invalid verifyParallel ${JSON.stringify(L.verifyParallel)}: expected an integer from 1 to ${MAX_PARALLEL}`);
  }
  if (L.removeWorktreeAfterMerge !== undefined && typeof L.removeWorktreeAfterMerge !== 'boolean') {
    fail(`invalid removeWorktreeAfterMerge ${JSON.stringify(L.removeWorktreeAfterMerge)}: expected true or false`);
  }
  for (const t of L.tasks) {
    if (!t || typeof t !== 'object' || typeof t.id !== 'string' || !ID_RE.test(t.id)) {
      fail(`invalid task id ${t && typeof t === 'object' ? String(t.id) : String(t)}: unsafe for paths and git, must match ${ID_RE}`);
    }
    for (const k of ['model', 'reviewModel']) {
      if (t[k] !== undefined && t[k] !== null && !TASK_MODELS.includes(t[k])) {
        fail(`invalid ${k} ${JSON.stringify(t[k])} of ${t.id}: expected one of ${TASK_MODELS.join(', ')}`);
      }
    }
    if (t.dependsOn !== undefined && t.dependsOn !== null) {
      if (!Array.isArray(t.dependsOn)) fail(`unsafe dependsOn of ${t.id}: not an array`);
      for (const d of t.dependsOn) {
        if (typeof d !== 'string' || !ID_RE.test(d)) fail(`unsafe prerequisite ${JSON.stringify(d)} of ${t.id}: must match ${ID_RE}`);
      }
    }
  }
}

// Whether a field has a value: any value that is not null or undefined and whose text is not blank,
// as the engine counted it before 0.5.0. A number counts; an empty or blank string does not.
const filled = value => value != null && String(value).trim() !== '';

// Whether the engine must set the task aside: it is marked so, or it has no acceptance and lacks a
// proof or a budget (a title-only task).
const needsAcceptanceOf = t => t.needsAcceptance === true || (!filled(t.acceptance) && (!filled(t.proof) || !filled(t.budget)));

function pick(t, lists, scalars) {
  const o = {};
  for (const k of lists) o[k] = Array.isArray(t[k]) ? t[k] : [];
  for (const k of scalars) o[k] = t[k] === undefined ? null : t[k];
  return o;
}

// The scheduling summary of every task: what the engine needs to order, set aside and resume tasks.
// The dispatch fields (title, acceptance, proof, budget, constraints) come from `task`.
function listing(L) {
  return L.tasks.map(t => {
    const o = pick(t, SUMMARY_LISTS, SUMMARY_SCALARS);
    o.needsAcceptance = needsAcceptanceOf(t);
    return o;
  });
}

// One task's full dispatch record. `needsAcceptance` is the ledger's own mark.
function taskRecord(t) {
  const o = pick(t, RECORD_LISTS, RECORD_SCALARS);
  o.needsAcceptance = t.needsAcceptance === true;
  return o;
}

function findTask(ctx, id) {
  const t = ctx.L.tasks.find(x => x.id === id);
  if (!t) fail(`no task ${id}`);
  return t;
}

const depsOf = t => (Array.isArray(t.dependsOn) ? t.dependsOn : []);

// ---- names -------------------------------------------------------------------------------------

const integrationBranchName = ctx => `task/${ctx.L.topic}/integration`;
const integrationPath = ctx => path.join(ctx.root, '.claude', 'worktrees', `${ctx.L.topic}-integration`);
const taskBranch = (ctx, id) => `task/${ctx.L.topic}/${id}`;
const taskPath = (ctx, id) => path.join(ctx.root, '.claude', 'worktrees', `${ctx.L.topic}-${id}`);
const combinedBase = (ctx, id) => `task/${ctx.L.topic}/${id}-base`;

// The base a task branches from: baseBranch, its one prerequisite's branch, or its -base branch.
function baseOf(ctx, t) {
  const deps = depsOf(t);
  if (deps.length === 0) return ctx.L.baseBranch;
  if (deps.length === 1) return taskBranch(ctx, deps[0]);
  return combinedBase(ctx, t.id);
}

function resolveStartRef(ctx) {
  const remote = `origin/${ctx.L.baseBranch}`;
  return refExists(ctx.root, `refs/remotes/${remote}`) ? remote : ctx.L.baseBranch;
}

// The ref commits are counted from: the start ref for baseBranch, otherwise the base branch.
function baseRefOf(ctx, t) {
  const base = baseOf(ctx, t);
  return base === ctx.L.baseBranch ? resolveStartRef(ctx) : base;
}

// ---- lock --------------------------------------------------------------------------------------

// The lock file as { bytes, text, unreadable, unsafe }: `bytes` and `text` are null when there is no
// lock or it cannot be read; `unreadable` says why a lock file that exists cannot be read; `unsafe`
// marks a lock that is no regular file of this user and is never read or replaced.
function lockState(ctx) {
  try {
    const bytes = readCheckedFile(ctx.lockFile, 'lock');
    return { bytes, text: bytes === null ? null : bytes.toString('utf8'), unreadable: null, unsafe: false };
  } catch (e) {
    return { bytes: null, text: null, unreadable: e.message, unsafe: e instanceof Failure };
  }
}

function readLockText(ctx) {
  const state = lockState(ctx);
  if (state.unsafe) fail(state.unreadable);
  return state.text;
}

function parseLock(text) {
  try {
    const lock = JSON.parse(text);
    return lock && typeof lock === 'object' ? lock : null;
  } catch {
    return null;
  }
}

const readLock = ctx => {
  const text = readLockText(ctx);
  return text === null ? null : parseLock(text);
};

const isLiveForeign = (lock, runId) => lock && lock.runId !== runId && Date.now() - Number(lock.at) < LOCK_TTL_MS;

// Whether the prepare that wrote this lock still runs. Its setup may take many minutes.
const stillPreparing = lock => lock.preparing === true && processState(lock.pid) === 'alive';

const lockedFailure = held => {
  const age = Math.round((Date.now() - Number(held.at)) / 60000);
  const way = stillPreparing(held) ? `it is still being prepared (process ${held.pid}); try again once that has ended` : 'pass takeover to replace it';
  fail(`another run (${held.runId}, heartbeat ${age} min ago) holds this ledger; ${way}`, { locked: true });
};

const errCode = e => e && e.code;

const sleepMs = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

let asideCount = 0;

// What identifies a guard judged abandoned: its text, or for a guard that cannot be read (text
// null) its file identity and time.
const sameGuard = (expected, text, st) =>
  expected.text !== null
    ? text === expected.text
    : text === null && st !== null && st.dev === expected.dev && st.ino === expected.ino && st.mtimeMs === expected.mtimeMs;

const readOrNull = file => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

const lstatOrNull = file => {
  try {
    return fs.lstatSync(file);
  } catch {
    return null;
  }
};

// Opens a guard file (the guard path, a guard moved aside, or a private guard file) without following
// a link and without blocking, and reads it only when the open file is a regular file. Returns null
// when nothing is there, otherwise { st, text, regular }: `text` is null when the file is no regular
// file (it is never read) or cannot be read; `st` is that of the open file, or of the path when it
// cannot be opened. For a regular file, `keep(st, text)` (when given) runs while the file is still open.
function openGuardFile(file, keep) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | OPEN_NOFOLLOW | OPEN_NONBLOCK);
  } catch (e) {
    if (errCode(e) === 'ENOENT') return null;
    const st = lstatOrNull(file);
    return st && { st, text: null, regular: st.isFile() };
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return { st, text: null, regular: false };
    const text = readOrNull(fd);
    if (keep) keep(st, text);
    return { st, text, regular: true };
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

// Moves the guard aside under a name unique to this caller and removes it only when it is the
// `expected` guard. Any other guard is linked back when the guard path is still free and otherwise
// left where it is; it is never deleted. Something that is no regular file is never the expected
// guard: it is put back (a directory by renaming, while the guard path is free). Returns whether the
// expected guard was removed.
function removeGuardIf(guard, token, expected) {
  const aside = `${guard}.aside-${token}-${++asideCount}`;
  try {
    fs.renameSync(guard, aside);
  } catch {
    return false;
  }
  const moved = openGuardFile(aside);
  if (moved && moved.regular && sameGuard(expected, moved.text, moved.text === null ? moved.st : null)) {
    fs.rmSync(aside, { force: true });
    return true;
  }
  try {
    fs.linkSync(aside, guard);
  } catch {
    try {
      if (moved && moved.st.isDirectory() && lstatOrNull(guard) === null) fs.renameSync(aside, guard);
    } catch {
      // Left aside; it is never deleted.
    }
    return false;
  }
  // The guard is back under its own name; this drops only the second name.
  fs.rmSync(aside, { force: true });
  return false;
}

// The owner a guard names ({ token, pid, host, at }), or null for content in another form.
function guardOwner(text) {
  try {
    const g = JSON.parse(text);
    return g && typeof g === 'object' && typeof g.token === 'string' ? g : null;
  } catch {
    return null;
  }
}

// What asking for process `pid` (signal 0) reports: 'alive' when it exists (also when it belongs to
// another user, EPERM), 'gone' only when no such process exists (ESRCH), and 'unknown' for a pid that is
// no positive integer or any other answer.
const processState = pid => {
  if (!Number.isInteger(pid) || pid <= 0) return 'unknown';
  try {
    process.kill(pid, 0);
    return 'alive';
  } catch (e) {
    const code = errCode(e);
    return code === 'EPERM' ? 'alive' : code === 'ESRCH' ? 'gone' : 'unknown';
  }
};

// A guard (or a private guard file) is abandoned when it is older than GUARD_ABANDON_MS, or when the
// process on this machine that it names no longer exists. Its age is that of the file, or the
// creation time it names when that is older and it names this machine. A guard that cannot be
// read, or names no owner, counts only by the age of its file; so does one naming another host.
function guardAbandoned(text, mtimeMs) {
  const now = Date.now();
  if (now - mtimeMs > GUARD_ABANDON_MS) return true;
  const owner = text ? guardOwner(text) : null;
  if (!owner || owner.host !== os.hostname()) return false;
  if (Number.isFinite(owner.at) && now - owner.at > GUARD_ABANDON_MS) return true;
  return processState(owner.pid) === 'gone';
}

// Removes a guard left behind by a crashed caller. Its content and age are read from one open
// file, so what is recorded is the guard judged abandoned; a guard that replaced it in the meantime
// carries another token and survives. Something at the guard path that is no regular file (a FIFO,
// a directory, a socket, a link) is a guard held by an unknown owner: it is never read, moved or
// removed, so waiting for it ends with the guard-wait timeout.
function breakAbandonedGuard(guard, token) {
  const g = openGuardFile(guard);
  if (!g || !g.regular || !guardAbandoned(g.text, g.st.mtimeMs)) return;
  removeGuardIf(guard, token, { text: g.text, dev: g.st.dev, ino: g.st.ino, mtimeMs: g.st.mtimeMs });
}

// Removes private guard files (`<guard>-new-<token>`, the files linked to create a guard) left by
// callers that are gone or older than GUARD_ABANDON_MS. A live caller's file is kept.
function removeAbandonedPrivateFiles(guard) {
  const dir = path.dirname(guard);
  const prefix = `${path.basename(guard)}-new-`;
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(prefix)) continue;
    const file = path.join(dir, name);
    const g = openGuardFile(file);
    if (g && g.regular && guardAbandoned(g.text, g.st.mtimeMs)) fs.rmSync(file, { force: true });
  }
}

// Removes the guard only while it is the one this caller created: the token is confirmed on the
// open file, and the path must still name that same file. A guard carrying another token, or
// anything that is no regular file, is never removed.
function releaseGuard(guard, content) {
  openGuardFile(guard, (held, text) => {
    if (text !== content) return;
    const now = lstatOrNull(guard);
    if (now && now.dev === held.dev && now.ino === held.ino) fs.rmSync(guard, { force: true });
  });
}

// The system error code and message, with the code named once: `<code>: <message>`, the message as
// it is when it already starts with its code, or `error: <message>` when there is no code.
function systemError(e) {
  const code = errCode(e);
  const message = e && e.message !== undefined ? e.message : String(e);
  if (!code) return `error: ${message}`;
  return message.startsWith(`${code}:`) ? message : `${code}: ${message}`;
}

// A failure to take the guard at all (it cannot be created, or waiting for it ran out); it is marked
// so that callers can tell it apart from a failure inside the guarded step.
function guardUnavailable(message, extra) {
  const e = new Failure(message, extra);
  e.guardUnavailable = true;
  throw e;
}

// Hard links are named only when the link step itself failed; otherwise the system error is.
const cannotCreateGuard = (guard, e, linking) =>
  guardUnavailable(`cannot create guard ${guard}: ${systemError(e)}${linking ? '; the file system must support hard links' : ''}`);

// Runs fn while holding the lock guard `<lock>.guard`, so that at most one caller at a time reads,
// judges and writes the run lock and the ledger. The guard's content (token, owner pid, host,
// creation time) is written to a private file first, which is then linked to the guard path; the
// link fails while a guard exists, and a guard never exists without its token.
function withLockGuard(ctx, fn) {
  const guard = `${ctx.lockFile}.guard`;
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const content = JSON.stringify({ token, pid: process.pid, host: os.hostname(), at: Date.now() }) + '\n';
  const fresh = `${guard}-new-${token}`;
  const deadline = Date.now() + GUARD_WAIT_MAX_MS;
  try {
    fs.writeFileSync(fresh, content, { flag: 'wx', mode: 0o600 });
  } catch (e) {
    cannotCreateGuard(guard, e, false);
  }
  try {
    let waited = false;
    for (;;) {
      try {
        fs.linkSync(fresh, guard);
        break;
      } catch (e) {
        if (errCode(e) !== 'EEXIST') cannotCreateGuard(guard, e, true);
      }
      if (!waited) {
        waited = true;
        removeAbandonedPrivateFiles(guard);
      }
      breakAbandonedGuard(guard, token);
      if (Date.now() > deadline) {
        guardUnavailable(`another run (unknown, holding the lock guard ${guard}) is using the run lock of this ledger; try again`, { locked: true });
      }
      sleepMs(5 + Math.floor(Math.random() * 20));
    }
  } finally {
    fs.rmSync(fresh, { force: true });
  }
  try {
    return fn();
  } finally {
    releaseGuard(guard, content);
  }
}

// Takes the lock under the guard. A live foreign lock is refused unless `takeover` is given.
// `takeover` replaces the lock of a run, not one a concurrent prepare has just taken: it refuses a
// lock whose prepare is still running and, without `heldRunId`, a lock written since this call
// started. A lock file that exists but cannot be read or parsed counts as held by an unknown live
// run: only a bare `takeover` replaces it, and a lock that is no regular file of this user is never
// replaced. With `heldRunId`, a lock of another run that does not name `heldRunId` is refused.
// Returns { previous, backup, written, tookOver }: the lock bytes before the call (null when there
// were none or they could not be read), the name the unreadable lock was moved aside to, the text
// this call wrote, and whether it replaced a live foreign lock; the written lock is marked
// `preparing` until settleLock.
function acquireLock(ctx, runId, takeover, heldRunId) {
  return withLockGuard(ctx, () => {
    const state = lockState(ctx);
    const previous = state.bytes;
    const held = state.text === null ? null : parseLock(state.text);
    const unknown = state.unreadable !== null || (state.text !== null && held === null);
    if (unknown && (state.unsafe || !takeover || heldRunId !== undefined)) {
      const why = state.unreadable !== null ? state.unreadable : `lock ${ctx.lockFile} cannot be parsed`;
      const replace = heldRunId === undefined ? 'only a bare takeover replaces a lock that cannot be read' : `a takeover of ${heldRunId} does not replace it`;
      fail(`another run (unknown, ${why}) may hold this ledger; ${state.unsafe ? 'it is never replaced' : replace}`, { locked: true });
    }
    if (heldRunId !== undefined && held && held.runId !== runId && held.runId !== heldRunId) lockedFailure(held);
    const tookOver = Boolean(isLiveForeign(held, runId));
    if (tookOver) {
      const at = Number(held.at);
      const sinceStart = heldRunId === undefined && at >= ctx.startedAt && at <= Date.now();
      if (!takeover || sinceStart || stillPreparing(held)) lockedFailure(held);
    } else if (held && held.runId === runId && stillPreparing(held)) {
      // A second prepare of this run would run setup in the integration worktree beside the first.
      fail(`an earlier prepare of ${runId} is still running (process ${held.pid})`);
    }
    // A lock whose bytes cannot be read is moved aside whole, so a failed prepare can put it back.
    let backup = null;
    if (unknown && previous === null) {
      backup = `${ctx.lockFile}.replaced-${process.pid}-${Date.now()}`;
      fs.renameSync(ctx.lockFile, backup);
    }
    const at = Date.now();
    const written = JSON.stringify({ runId, at, pid: process.pid, preparing: true }) + '\n';
    try {
      writeAtomic(ctx.lockFile, written);
    } catch (e) {
      // Still under the guard: the moved lock goes back, but never over something at the lock path.
      if (backup === null) throw e;
      if (lstatOrNull(ctx.lockFile) !== null) {
        fail(`cannot write the lock ${ctx.lockFile}: ${systemError(e)}; something is at the lock path, so the previous lock is kept at ${backup}`);
      }
      try {
        fs.renameSync(backup, ctx.lockFile);
      } catch (renameError) {
        if (e && typeof e === 'object') e.message = `${e.message}${cannotPutBack(renameError, backup)}`;
      }
      throw e;
    }
    return { previous, backup, written, runId, at, tookOver };
  });
}

// What follows the original error when the moved-aside lock could not be renamed back: the rename
// error and where the previous lock is kept.
const cannotPutBack = (renameError, backup) =>
  `; cannot put back the previous lock: ${systemError(renameError)}; the previous lock is kept at ${backup}`;

// Drops the `preparing` mark once prepare has succeeded, unless another call has replaced the lock.
// The moved-aside lock is removed even when the guard cannot be taken: it is private to this call.
function settleLock(ctx, { backup, written, runId, at }) {
  try {
    withLockGuard(ctx, () => {
      if (readLockText(ctx) === written) writeAtomic(ctx.lockFile, JSON.stringify({ runId, at }) + '\n');
    });
  } finally {
    if (backup !== null) fs.rmSync(backup, { force: true });
  }
}

// Puts back the exact lock that was there before acquireLock, unless the lock path no longer holds
// this call's text (another call replaced it, or it is now a link, a FIFO, another user's file or too
// large to read); the lock path is left as it is then, and the moved-aside lock is removed. When
// removing or rewriting the lock fails, the error is marked `lockStillThisCalls`.
function restoreLock(ctx, { previous, backup, written }) {
  withLockGuard(ctx, () => {
    if (lockState(ctx).text !== written) {
      if (backup !== null) fs.rmSync(backup, { force: true });
      return;
    }
    if (backup !== null) {
      fs.renameSync(backup, ctx.lockFile);
      return;
    }
    try {
      if (previous === null) fs.rmSync(ctx.lockFile, { force: true });
      else writeAtomic(ctx.lockFile, previous);
    } catch (e) {
      if (e && typeof e === 'object') e.lockStillThisCalls = true;
      throw e;
    }
  });
}

// Applies `change` to the freshly read ledger and removes the lock, all under the guard. Before
// anything is written, the lock path must be absent or a regular file of this user. With a runId, a
// live lock of another run, or a lock that cannot be read, fails the call before anything is
// written, and only a lock naming that run is removed. A lock that is read but cannot be parsed
// names no run, so it is left in place (as kept tests pin).
function finishUnderLock(ctx, runId, change) {
  withLockGuard(ctx, () => {
    const st = lstatOrNull(ctx.lockFile);
    if (st) checkFileStat(st, ctx.lockFile, 'lock', true);
    let lock = null;
    if (runId !== undefined) {
      const state = lockState(ctx);
      if (state.unsafe) fail(state.unreadable);
      if (state.unreadable !== null) {
        fail(`another run (unknown, ${state.unreadable}) may hold this ledger; finish of ${runId} changed nothing (locked: true)`, { locked: true });
      }
      lock = state.text === null ? null : parseLock(state.text);
    }
    if (runId !== undefined && isLiveForeign(lock, runId)) {
      const age = Math.round((Date.now() - Number(lock.at)) / 60000);
      fail(`another run (${lock.runId}, heartbeat ${age} min ago) holds this ledger; finish of ${runId} changed nothing (locked: true)`, { locked: true });
    }
    updateLedgerGuarded(ctx, change);
    if (runId === undefined || (lock && lock.runId === runId)) fs.rmSync(ctx.lockFile, { force: true });
  });
}

// Sets the lock's `at` to now, keeping its runId, but only while the lock names `runId`. Without a
// runId nothing is refreshed. The caller holds the guard.
function refreshLockGuarded(ctx, runId) {
  if (runId === undefined) return;
  const lock = readLock(ctx);
  if (!lock || lock.runId !== runId) return;
  writeAtomic(ctx.lockFile, JSON.stringify({ ...lock, at: Date.now() }) + '\n');
}

// ---- inbox -------------------------------------------------------------------------------------

// Writes lines carried over from a moved inbox back to the inbox path, never through a link. A free
// path is created exclusively; an inbox a writer created in the meantime is appended to only when the
// open file is a regular file with exactly one link (its owner is not checked: anyone may write the
// inbox). A write that fails partway truncates the file back to its size before the write (zero for
// an inbox this call created), but only while its size is still that plus the bytes this call wrote,
// so lines another writer appended meanwhile are never cut. Returns 'written'; 'skipped' when nothing
// is left written, in every other case; 'joined' when another writer appended after bytes this call
// wrote, so its first line is joined to the incomplete line written last (ingestion still reads it,
// see parseInboxLine); or 'partial' when the file was otherwise not truncated back.
// Errors from closing are ignored.
function carryOver(inboxFile, text) {
  const closeQuietly = fd => {
    try {
      fs.closeSync(fd);
    } catch {
      // Closing changes nothing about what was written.
    }
  };
  let fd;
  let size = 0;
  try {
    fd = fs.openSync(inboxFile, OPEN_CREATE_NEW | fs.constants.O_APPEND);
  } catch (e) {
    if (errCode(e) !== 'EEXIST') return 'skipped';
    try {
      fd = fs.openSync(inboxFile, fs.constants.O_WRONLY | fs.constants.O_APPEND | OPEN_NOFOLLOW | OPEN_NONBLOCK);
    } catch {
      return 'skipped';
    }
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.nlink !== 1) {
        closeQuietly(fd);
        return 'skipped';
      }
      size = st.size;
    } catch {
      closeQuietly(fd);
      return 'skipped';
    }
  }
  let wrote = 0;
  try {
    const bytes = Buffer.from(text, 'utf8');
    while (wrote < bytes.length) wrote += fs.writeSync(fd, bytes, wrote, bytes.length - wrote);
    return 'written';
  } catch {
    try {
      // Another writer appended meanwhile: after bytes of this call, the line written last is
      // incomplete and the other writer's line is joined to it; ingestion reads that line from its
      // ending.
      if (fs.fstatSync(fd).size !== size + wrote) return wrote > 0 ? 'joined' : 'partial';
      fs.ftruncateSync(fd, size);
      return 'skipped';
    } catch {
      return 'partial';
    }
  } finally {
    closeQuietly(fd);
  }
}

// Parses one inbox line. A line that is not valid JSON may be the incomplete line a failed carry-over
// left, with a line another writer appended joined to it (see carryOver). Its ending is then read
// instead: starting at the last `{` of the line and moving left, the first ending that parses as a
// JSON value is taken, so the joined line is read whole and the incomplete part before it is dropped.
// At most JOINED_LINE_TRIES positions are tried per line, which bounds the work on a hostile line.
// Returns the parsed value, or undefined when nothing parses.
function parseInboxLine(line) {
  try {
    return JSON.parse(line);
  } catch {
    // Tried from its ending below.
  }
  let p = line.length;
  for (let tries = 0; tries < JOINED_LINE_TRIES; tries++) {
    p = line.lastIndexOf('{', p - 1);
    if (p <= 0) return undefined;
    try {
      return JSON.parse(line.slice(p));
    } catch {
      // A position further left may start the joined line.
    }
  }
  return undefined;
}

// Reads the inbox and appends its valid entries to ctx.L.tasks. Returns the added ids and a
// `consume(written)` function that renames the inbox once the caller has saved the ledger as the
// text `written`. Callers hold the lock guard from reading the ledger to consuming the inbox.
function ingestInbox(ctx) {
  // Anyone who can write the inbox may have written it, so its owner is not checked; a FIFO or a
  // symlink is still refused.
  const read = openCheckedFile(ctx.inboxFile, 'inbox', { own: false, encoding: 'utf8' });
  if (read === null) return { added: [], consume: () => [] };
  const text = read.content;
  const taken = new Set(ctx.L.tasks.map(t => t.id));
  // BigInt keeps every generated id of the form T<n> and every increment effective, however long
  // the ledger's ids are, so the loop below always terminates.
  let next = 0n;
  for (const id of taken) {
    const n = BigInt(id.slice(1));
    if (n > next) next = n;
  }
  const added = [];

  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const o = parseInboxLine(line);
    if (!o || typeof o !== 'object' || Array.isArray(o)) continue;
    if (typeof o.title !== 'string' || o.title === '') continue;

    const stored = {};
    for (const k of TASK_KEYS) if (Object.prototype.hasOwnProperty.call(o, k)) stored[k] = o[k];
    // A line without an acceptance is kept, marked so that the engine does not start it; the
    // inbox itself never sets the mark.
    delete stored.needsAcceptance;
    if (typeof o.acceptance !== 'string' || o.acceptance.trim() === '') {
      stored.acceptance = '';
      stored.needsAcceptance = true;
    }
    let id = typeof o.id === 'string' && INBOX_ID_RE.test(o.id) && !taken.has(o.id) ? o.id : null;
    if (!id) {
      do next++;
      while (taken.has(`T${next}`));
      id = `T${next}`;
    }
    taken.add(id);
    stored.id = id;
    stored.files = Array.isArray(o.files) ? o.files.map(String) : o.files == null ? [] : [String(o.files)];
    stored.dependsOn = Array.isArray(o.dependsOn) ? o.dependsOn.filter(d => typeof d === 'string' && ID_RE.test(d)) : [];
    stored.status = 'todo';
    for (const k of ['branch', 'base', 'worktree', 'pr', 'evidence']) stored[k] = null;
    ctx.L.tasks.push(stored);
    added.push(id);
  }

  // When the inbox cannot be moved aside, the ledger gets back its bytes from before this call and
  // the inbox stays, so a later call ingests each line exactly once. That restore happens only
  // while the ledger still holds what this call wrote; an inbox that is gone, whatever the error,
  // has nothing left to process twice. Returns warnings for the answer.
  const consume = written => {
    const kept = `${ctx.inboxFile}.ingested-${Date.now()}`;
    try {
      fs.renameSync(ctx.inboxFile, kept);
    } catch (e) {
      if (!fs.existsSync(ctx.inboxFile)) return [];
      let outcome = 'the ledger is unchanged';
      if (written !== undefined) {
        let current = null;
        try {
          current = readCheckedFile(ctx.ledgerFile, 'ledger', { encoding: 'utf8' });
        } catch {
          // Not the ledger this call wrote.
        }
        if (current === written) writeAtomic(ctx.ledgerFile, ctx.ledgerBytes);
        else outcome = 'the ledger was not restored';
      }
      fail(`cannot move the inbox ${ctx.inboxFile} aside: ${e.message}; ${outcome}`);
    }
    // Lines appended after the read above go back into a fresh inbox. The moved file is read only
    // when it is the regular file read above, through the same checked read.
    let now = null;
    try {
      const moved = openCheckedFile(kept, 'moved inbox', { own: false, encoding: 'utf8' });
      if (moved && moved.st.dev === read.st.dev && moved.st.ino === read.st.ino) now = moved.content;
    } catch {
      // Skipped below.
    }
    if (now === null) {
      return [`the moved inbox ${kept} is not the file that was read; lines appended to it after the read were not carried over`];
    }
    if (!(now.length > text.length && now.startsWith(text))) return [];
    const carried = carryOver(ctx.inboxFile, now.slice(text.length));
    if (carried === 'written') return [];
    const warning = `lines appended to the inbox after it was read were not carried over; they remain in ${kept}`;
    if (carried === 'joined') {
      return [`${warning}; the inbox may hold part of these lines, and a line another writer appended is joined to the last, incomplete one; the next sync drops the incomplete line and still reads the appended one; check ${ctx.inboxFile}`];
    }
    return [carried === 'partial' ? `${warning}; the inbox may hold part of these lines` : warning];
  };
  return { added, consume };
}

// ---- commands ----------------------------------------------------------------------------------

function opFinish(ctx, [runStatus, reason, runId]) {
  if (!RUN_STATUSES.includes(runStatus)) fail(`bad runStatus ${runStatus}: expected one of ${RUN_STATUSES.join(', ')}`);
  finishUnderLock(ctx, runId, L => {
    L.runStatus = runStatus;
    L.stopReason = reason === undefined || reason === '' ? null : reason;
  });
  return { runStatus, tasks: listing(ctx.L) };
}

// status <id> <status> [evidence] [reviewed]: `reviewed` (with `blocked`) records the head of the
// task branch a review judged, so a restart of that unchanged head is not sent straight back to review.
function opStatus(ctx, [id, status, evidence, flag]) {
  findTask(ctx, id);
  if (!SETTABLE.includes(status)) fail(`status ${status} not settable: expected one of ${SETTABLE.join(', ')}`);
  if (flag !== undefined && !(flag === 'reviewed' && status === 'blocked')) fail(`bad flag ${flag}: only blocked takes reviewed`);
  const head = flag === 'reviewed' ? git(ctx.root, 'rev-parse', '-q', '--verify', `refs/heads/${taskBranch(ctx, id)}`) : null;
  updateLedger(ctx, () => {
    const t = findTask(ctx, id);
    // The engine blocks a task whose merge answer it never got. When that merge landed, `merged` stands.
    if (status === 'blocked' && t.status === 'merged') fail(`${id} is already merged`, { merged: true });
    t.status = status;
    if (evidence !== undefined) t.evidence = String(evidence).slice(0, EVIDENCE_MAX);
    if (head && head.status === 0) t.reviewedHead = head.stdout.trim();
  });
  return { id, status };
}

// task <id>: the full dispatch record of one task, read from the ledger as it is now.
function opTask(ctx, [id]) {
  if (typeof id !== 'string' || !ID_RE.test(id)) fail(`bad task id ${JSON.stringify(id)}: must match ${ID_RE}`);
  return { task: taskRecord(findTask(ctx, id)) };
}

// lock <runId>: whether the run lock still names `runId`, refreshed when it does. The engine asks after
// it waited out a usage limit, before it writes anything again: a run whose lock went stale and was
// taken over by another run in the meantime stops without touching the ledger.
function opLock(ctx, [runId]) {
  if (typeof runId !== 'string' || !RUN_ID_RE.test(runId)) fail(`bad run id ${JSON.stringify(runId)}: must match ${RUN_ID_RE}`);
  return withLockGuard(ctx, () => {
    const lock = readLock(ctx);
    const held = Boolean(lock && lock.runId === runId);
    if (held) refreshLockGuarded(ctx, runId);
    return { held, holder: lock && typeof lock.runId === 'string' ? lock.runId : null };
  });
}

// Ingests the inbox and refreshes the lock under the guard, so overlapping calls process the inbox one after
// the other from the ledger as the previous one left it.
// sync <runId> [known <T1,T2,...>]: `known` names the tasks the caller already has; they are left
// out of `tasks`, so a heartbeat answer stays a few bytes long (the relay copies every byte of it).
const KNOWN_IDS_RE = /^T[0-9]+(,T[0-9]+)*$/;
function opSync(ctx, [runId, knownFlag, knownList, ...extra]) {
  let known = new Set();
  if (knownFlag !== undefined) {
    if (knownFlag !== 'known' || typeof knownList !== 'string' || !KNOWN_IDS_RE.test(knownList) || extra.length > 0) {
      fail(`bad sync arguments: expected known <T1,T2,...>, got ${JSON.stringify([knownFlag, knownList, ...extra])}`);
    }
    known = new Set(knownList.split(','));
  }
  return withLockGuard(ctx, () => {
    refreshLockGuarded(ctx, runId);
    Object.assign(ctx, readLedgerFile(ctx.ledgerFile));
    const { added, consume } = ingestInbox(ctx);
    const warnings = consume(added.length ? persistLedger(ctx) : undefined);
    const tasks = listing(ctx.L).filter(t => !known.has(t.id));
    return { added, tasks, ...(warnings.length ? { warnings } : {}) };
  });
}

// Does `from` reach `to` through dependsOn, transitively?
function reaches(L, from, to) {
  const byId = new Map(L.tasks.map(t => [t.id, t]));
  const seen = new Set();
  const stack = [from];
  while (stack.length) {
    const cur = byId.get(stack.pop());
    if (!cur) continue;
    for (const d of depsOf(cur)) {
      if (d === to) return true;
      if (!seen.has(d)) {
        seen.add(d);
        stack.push(d);
      }
    }
  }
  return false;
}

function overlapWarnings(L) {
  const warnings = [];
  const tasks = L.tasks;
  for (let i = 0; i < tasks.length; i++) {
    for (let j = i + 1; j < tasks.length; j++) {
      const a = tasks[i];
      const b = tasks[j];
      if (a.status === 'merged' || b.status === 'merged') continue;
      if (!globListsOverlap(a.files, b.files)) continue;
      if (reaches(L, a.id, b.id) || reaches(L, b.id, a.id)) continue;
      warnings.push(`${a.id} and ${b.id} have overlapping files globs but no dependsOn path links them; their merges may conflict`);
    }
  }
  return warnings;
}

// prepare <runId> [takeover [heldRunId]]
function opPrepare(ctx, [runId, takeover, heldRunId]) {
  if (typeof runId !== 'string' || !RUN_ID_RE.test(runId)) fail(`bad runId ${JSON.stringify(runId)}: must match ${RUN_ID_RE}`);
  if (takeover !== 'takeover') heldRunId = undefined;
  if (heldRunId !== undefined && !RUN_ID_RE.test(heldRunId)) fail(`bad held runId ${JSON.stringify(heldRunId)}: must match ${RUN_ID_RE}`);
  agentsOf(ctx.L);

  const lock = acquireLock(ctx, runId, takeover === 'takeover', heldRunId);

  try {
    const { root, L } = ctx;
    const warnings = [];

    if (git(root, 'ls-files', '--error-unmatch', '--', '.claude/verify.cmd').status !== 0) {
      fail('.claude/verify.cmd is not tracked in the main checkout; commit it before starting a run');
    }

    if (git(root, 'remote', 'get-url', 'origin').status === 0) {
      // A fetch that hangs (an unreachable host, a prompt nobody answers) is given up after
      // FETCH_TIMEOUT_MS and warned about like a failed one; the run starts from the local refs.
      const f = run('git', ['fetch', '-q', 'origin'], root, { timeout: FETCH_TIMEOUT_MS });
      if (f.status !== 0) {
        const why = f.error && f.error.code === 'ETIMEDOUT' ? `timed out after ${FETCH_TIMEOUT_MS / 1000} s` : (f.stderr || f.stdout || `exit ${exitCode(f)}`).trim();
        warnings.push(`git fetch origin failed: ${why}`);
      }
    }

    const start = resolveStartRef(ctx);
    // Verify and merge take the check from there, so without it every task would fail at its end.
    if (git(root, 'show', `${start}:.claude/verify.cmd`).stdout.trim() === '') {
      fail(`.claude/verify.cmd is missing or empty on ${start}, where the tasks start; ${start === L.baseBranch ? 'commit it there' : 'push it there'} before starting a run`);
    }
    const intBranch = integrationBranchName(ctx);
    let integration = worktreeOfBranch(root, intBranch);
    if (!integration) {
      integration = integrationPath(ctx);
      dropStaleRegistration(root, integration, intBranch);
      if (hasBranch(root, intBranch)) gitOk(root, 'worktree', 'add', '-q', integration, intBranch);
      else gitOk(root, 'worktree', 'add', '-q', '-b', intBranch, integration, start);
    }

    // The commit the run starts from, recorded once: while no task is merged, the integration branch is
    // still at it. Dependency changes of the run are counted from there, whatever the base takes in later.
    const tip = gitOk(integration, 'rev-parse', 'HEAD');
    const startCommit = git(root, 'merge-base', '--is-ancestor', tip, start).status === 0 ? tip : null;

    if (L.setup) {
      const c = shellCheck(L, L.setup, integration);
      if (!c.ok) fail(`setup \`${L.setup}\` failed in ${integration} with exit ${c.code}`, { tail: c.tail });
    } else {
      warnings.push('the ledger has no `setup` command; worktrees start without installed dependencies');
    }

    const probe = '.claude/worktrees/.tasks-git-probe';
    if (git(root, 'check-ignore', '-q', '--', probe).status !== 0) {
      warnings.push('.claude/worktrees/ is not gitignored; add it to .gitignore so task worktrees stay out of the main checkout');
    }

    // Ingestion, the run state and the ledger write happen under the guard, from the ledger as it
    // is now; overlap warnings include the tasks just added. Every check of that fresh copy runs
    // before the write, so after it only the answer is built.
    let agents;
    const added = withLockGuard(ctx, () => {
      // Setup may have outlived the run: one that paused meanwhile has recorded its end and dropped the lock.
      const now = readLock(ctx);
      if (!now || now.runId !== runId || now.pid !== process.pid) fail(`run ${runId} no longer holds the ledger's lock, so its prepare changed nothing`);
      Object.assign(ctx, readLedgerFile(ctx.ledgerFile));
      agents = agentsOf(ctx.L);
      const { added: ids, consume } = ingestInbox(ctx);
      for (const t of ctx.L.tasks) if (t.status === 'in_progress' || t.status === 'done') t.status = 'todo';
      warnings.push(...overlapWarnings(ctx.L));
      ctx.L.runStatus = 'running';
      ctx.L.stopReason = null;
      ctx.L.integrationBranch = intBranch;
      if (startCommit !== null && ctx.L.startCommit === undefined && !ctx.L.tasks.some(t => t.status === 'merged')) ctx.L.startCommit = startCommit;
      warnings.push(...consume(persistLedger(ctx)));
      return ids;
    });
    // A racing takeover that started late still finds this lock `preparing` and is refused.
    if (lock.tookOver) sleepMs(Math.max(0, lock.at + TAKEOVER_SETTLE_MS - Date.now()));
    try {
      settleLock(ctx, lock);
    } catch {
      // The mark is harmless once this process has exited.
    }

    const maxParallel = ctx.L.maxParallel === undefined ? DEFAULT_PARALLEL : ctx.L.maxParallel;
    const verifyParallel = ctx.L.verifyParallel === undefined ? DEFAULT_VERIFY_PARALLEL : ctx.L.verifyParallel;
    return { added, agents, integration, maxParallel, verifyParallel, prs: ctx.L.prs === true, root, start, tasks: listing(ctx.L), warnings };
  } catch (e) {
    try {
      restoreLock(ctx, lock);
    } catch (restoreError) {
      // Without the guard the lock still holds this call's text, so the moved-aside lock is the only
      // copy of the previous one and stays. When renaming it back failed, it stays as well, and the
      // rename error follows the original one. Without a moved-aside lock, any restore error follows
      // the original one, which keeps its `locked` value; when the lock still holds this call's text,
      // or the guard was not taken to find out, that is said too.
      if (lock.backup === null) {
        if (e && typeof e === 'object') {
          const why = restoreError instanceof Failure ? restoreError.message : systemError(restoreError);
          const still = restoreError && (restoreError.lockStillThisCalls || restoreError.guardUnavailable);
          e.message += `; ${why}${still ? "; the lock still holds this call's text" : ''}`;
        }
        throw e;
      }
      if (e && typeof e === 'object') {
        e.message += restoreError.guardUnavailable
          ? `; the previous lock is kept at ${lock.backup}`
          : cannotPutBack(restoreError, lock.backup);
      }
    }
    throw e;
  }
}

// Creates task/<topic>/<id>-base with every prerequisite merged in, using a temporary detached
// worktree so the branch only appears once all merges succeeded.
function createCombinedBase(ctx, t) {
  const { root } = ctx;
  const deps = depsOf(t);
  const tmp = taskPath(ctx, `${t.id}-base`);
  dropStaleRegistration(root, tmp, null);
  gitOk(root, 'worktree', 'add', '-q', '--detach', tmp, taskBranch(ctx, deps[0]));
  try {
    for (const dep of deps.slice(1)) {
      const m = git(tmp, 'merge', '--no-ff', '--no-edit', '-q', '-m', `combine ${dep} into ${t.id}-base`, taskBranch(ctx, dep));
      if (m.status !== 0) {
        git(tmp, 'merge', '--abort');
        fail(`prerequisites of ${t.id} conflict with each other (merging ${dep}): ${(m.stdout + m.stderr).trim()}`);
      }
    }
    gitOk(tmp, 'branch', combinedBase(ctx, t.id), 'HEAD');
  } finally {
    git(root, 'worktree', 'remove', '--force', tmp);
  }
}

function opWorktree(ctx, [id]) {
  const { root, L } = ctx;
  const t = findTask(ctx, id);
  for (const dep of depsOf(t)) {
    const d = L.tasks.find(x => x.id === dep);
    if (!d) fail(`prerequisite ${dep} of ${id} is not in the ledger`);
    if (d.status !== 'merged') fail(`prerequisite ${dep} is ${d.status}, not merged`);
  }

  const branch = taskBranch(ctx, id);
  const base = baseOf(ctx, t);
  let worktree = worktreeOfBranch(root, branch);
  if (!worktree) {
    worktree = taskPath(ctx, id);
    dropStaleRegistration(root, worktree, branch);
    if (hasBranch(root, branch)) {
      gitOk(root, 'worktree', 'add', '-q', worktree, branch);
    } else {
      const deps = depsOf(t);
      if (deps.length >= 2 && !hasBranch(root, base)) createCombinedBase(ctx, t);
      const from = deps.length === 0 ? resolveStartRef(ctx) : base;
      gitOk(root, 'worktree', 'add', '-q', '-b', branch, worktree, from);
    }
  }

  updateLedger(ctx, () => Object.assign(findTask(ctx, id), { status: 'in_progress', branch, base, worktree }));
  // What a restarted task already has: its commits beyond the base, its head, and the head the last
  // blocking review judged. The engine verifies an unreviewed branch before it starts an implementer.
  const counted = git(worktree, 'rev-list', '--count', `${baseRefOf(ctx, t)}..HEAD`);
  const commits = counted.status === 0 ? Number(counted.stdout.trim()) : 0;
  const head = git(worktree, 'rev-parse', 'HEAD').stdout.trim();
  const reviewedHead = typeof t.reviewedHead === 'string' ? t.reviewedHead : null;
  // Uncommitted or untracked work an interrupted attempt left behind (a usage limit, a crash).
  const status = git(worktree, 'status', '--porcelain');
  const dirty = status.status === 0 && status.stdout.trim() !== '';
  return { id, branch, base, worktree, commits, head, reviewedHead, dirty };
}

function taskWorktree(ctx, t) {
  if (typeof t.worktree === 'string' && t.worktree && fs.existsSync(t.worktree)) {
    const known = worktrees(ctx.root).find(w => w.path === t.worktree && w.branch === taskBranch(ctx, t.id));
    if (known) return t.worktree;
  }
  return worktreeOfBranch(ctx.root, taskBranch(ctx, t.id));
}

// The verify command committed on the task's base ref, never the copy in a worktree. A missing or
// empty one fails the call; no check is ever skipped.
function baseVerifyCmd(ctx, t) {
  const baseRef = baseRefOf(ctx, t);
  const r = git(ctx.root, 'show', `${baseRef}:.claude/verify.cmd`);
  if (r.status !== 0) fail(`${t.id}: .claude/verify.cmd is not tracked on the base ${baseRef}; commit it there before verifying`);
  const command = r.stdout.trim();
  if (!command) fail(`${t.id}: .claude/verify.cmd is empty on ${baseRef}; commit a check there before verifying`);
  return command;
}

// Refuses a task whose branch changes .claude/verify.cmd since it left its base, in any spelling of
// upper and lower case: a task must not rewrite the check that judges it.
function refuseVerifyCmdChange(ctx, t) {
  const branch = taskBranch(ctx, t.id);
  const baseRef = baseRefOf(ctx, t);
  const d = git(ctx.root, 'diff', '--name-only', '--no-renames', '-z', `${baseRef}...refs/heads/${branch}`);
  if (d.status !== 0) fail(`${t.id}: cannot compare .claude/verify.cmd of ${branch} with ${baseRef}: ${(d.stderr || d.stdout).trim()}`);
  const changed = d.stdout.split('\0').find(p => p.toLowerCase() === '.claude/verify.cmd');
  if (changed) {
    fail(`${t.id}: ${branch} modifies ${changed} compared with ${baseRef}; change verify.cmd outside a run, then retry the task`);
  }
}

// The ignored files and folders of a worktree as git matches them, a folder that is ignored as a whole
// as one entry, without its trailing slash.
const ignoredEntries = worktree =>
  gitOk(worktree, 'status', '--porcelain', '-z', '--no-renames', '--ignored=matching', '--untracked-files=all')
    .split('\0').filter(l => l.startsWith('!! ')).map(l => l.slice(3).replace(/\/$/, ''));

// What is on disk in a worktree, as Map(path -> description): every folder, and every file with its
// executable bit and the hash of its bytes, read from the disk, because git status does not show every difference
// (empty folders, core.fileMode, line endings, clean filters, letter case). An ignored entry counts by its
// name and by whether it is a folder, links followed (node_modules may be a folder in one worktree and a
// link in another); its content is not read.
function filesOnDisk(worktree) {
  const ignored = new Set(ignoredEntries(worktree).map(p => p.normalize()));
  const files = new Map();
  const walk = dir => {
    for (const name of fs.readdirSync(path.join(worktree, dir)).sort()) {
      if (dir === '' && name === '.git') continue;
      const rel = dir === '' ? name : `${dir}/${name}`;
      const full = path.join(worktree, rel);
      const st = fs.lstatSync(full);
      if (ignored.has(rel.normalize())) {
        const target = st.isSymbolicLink() ? fs.statSync(full, { throwIfNoEntry: false }) : st;
        files.set(rel, `ignored ${target && target.isDirectory() ? 'folder' : 'file'}`);
      } else if (st.isDirectory()) {
        files.set(rel, 'folder');
        walk(rel);
      } else if (st.isSymbolicLink()) {
        files.set(rel, `link ${fs.readlinkSync(full)}`);
      } else if (st.isFile()) {
        files.set(rel, `file ${st.mode & 0o100 ? 'x' : '-'} ${crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')}`);
      } else {
        fail(`${rel} is neither a file, a folder nor a link`);
      }
    }
  };
  walk('');
  return files;
}

const digestOf = files => crypto.createHash('sha256').update(JSON.stringify([...files])).digest('hex');

// The record of a check that just passed in `worktree` on `commit`, or null when it may have seen other
// files than the commit's: HEAD moved, something is changed or untracked, a file is hidden from git
// status (skip-worktree, assume-unchanged), or there is a submodule, whose files a commit does not hold.
// `files` is the digest of what was on disk. Any failure means no record.
function verifyRecord(worktree, commit, command) {
  try {
    const clean = gitOk(worktree, 'rev-parse', 'HEAD') === commit
      && gitOk(worktree, 'status', '--porcelain', '--untracked-files=all') === ''
      && gitOk(worktree, 'ls-files', '-v', '-s', '-z').split('\0').every(l => l === '' || (l.startsWith('H ') && !l.startsWith('H 160000 ')));
    return clean ? { command, commit, files: digestOf(filesOnDisk(worktree)) } : null;
  } catch {
    return null;
  }
}

// Writes the task's `verifyPassed` (the commit, the command and the files the check passed on), or removes
// it for `record` null. Best effort: the answer of a check never depends on this write. Without a
// record the merge runs the full check, and an outdated one counts only for the branch's tip, which the
// engine merges only after a verify that passed on it.
function recordVerify(ctx, id, record) {
  if (record === null && findTask(ctx, id).verifyPassed === undefined) return;
  try {
    updateLedger(ctx, () => {
      const t = findTask(ctx, id);
      if (record === null) delete t.verifyPassed;
      else t.verifyPassed = record;
    });
  } catch {
    // See above.
  }
}

function opVerify(ctx, [id]) {
  const t = findTask(ctx, id);
  const worktree = taskWorktree(ctx, t);
  if (!worktree) fail(`worktree for ${id} missing`);
  refuseVerifyCmdChange(ctx, t);
  const command = baseVerifyCmd(ctx, t);

  const branch = taskBranch(ctx, id);
  const baseRef = baseRefOf(ctx, t);
  const commits = Number(gitOk(worktree, 'rev-list', '--count', `${baseRef}..HEAD`));
  if (!(commits > 0)) fail(`${id}: no commits on ${branch} beyond ${baseRef}`);

  const commit = gitOk(worktree, 'rev-parse', 'HEAD');
  const st = git(worktree, 'status', '--porcelain', '--untracked-files=all');
  if (st.status !== 0) fail(`git status failed in ${worktree}: ${st.stderr.trim()}`);
  const dirty = st.stdout.split('\n').filter(Boolean);
  if (dirty.length) fail(`${id}: uncommitted changes in ${worktree}`, { dirty });

  const c = shellCheck(ctx.L, command, worktree);
  recordVerify(ctx, id, c.ok ? verifyRecord(worktree, commit, command) : null);
  if (!c.ok) fail(`${id}: verify.cmd exited ${c.code}`, { tail: c.tail });

  return { id, commits, verify: 'passed', tail: c.tail };
}

const appendEvidence = (old, text) => (old ? `${old} | ${text}` : text).slice(0, EVIDENCE_MAX);

// Marks the task merged in the freshly read ledger, appending `text` to its evidence.
function markMerged(ctx, id, text) {
  updateLedger(ctx, () => {
    const t = findTask(ctx, id);
    t.status = 'merged';
    t.evidence = appendEvidence(t.evidence, text);
  });
}

// The paths that git names, as it prints them without quotes, when untracked files block a merge:
// files that would be overwritten or removed, and directories that would lose untracked files (git
// run with LC_ALL=C).
function untrackedBlockers(output) {
  const lines = output.split(/\r?\n/);
  const paths = [];
  const add = p => {
    if (p && !paths.includes(p)) paths.push(p);
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const single = /untracked working tree file '(.+)' would be (?:overwritten|removed) by merge/i.exec(l)
      || /updating '(.+)' would lose untracked files in it/i.exec(l);
    if (single) {
      add(single[1]);
      continue;
    }
    if (!/untracked working tree files would be (?:overwritten|removed) by merge|directories would lose untracked files in them/i.test(l)) continue;
    for (i++; i < lines.length && /^\t/.test(lines[i]); i++) add(lines[i].slice(1));
    i--;
  }
  return paths;
}

// Runs `fn` while holding the merge lock of the integration worktree: a file in its git directory that
// names the holding process. Every merge goes through the one integration worktree, and a detached merge
// can outlive the call that started it, so a second merge (another run after a takeover, or a retry) must
// never touch the worktree while the first one is alive. A lock whose process is gone, or that is older
// than LOCK_TTL_MS, is taken over.
function withMergeLock(integration, fn) {
  const mergeLockFile = path.join(gitOk(integration, 'rev-parse', '--absolute-git-dir'), 'tasks-ledger-merge.lock');
  const take = () => {
    const fd = fs.openSync(mergeLockFile, 'wx');
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }));
    fs.closeSync(fd);
  };
  try {
    take();
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    let holder = null;
    try {
      holder = JSON.parse(fs.readFileSync(mergeLockFile, 'utf8'));
    } catch {
      holder = null;
    }
    // A lock from before the machine last booted is dead whatever process now has its pid.
    const bootedAt = Date.now() - os.uptime() * 1000;
    const at = Number(holder && holder.at);
    const live = holder && at > bootedAt && Date.now() - at < LOCK_TTL_MS && processState(holder.pid) === 'alive';
    if (live) fail(`another merge is running in ${integration} (pid ${holder.pid}); try again when it has finished`, { locked: true });
    fs.rmSync(mergeLockFile, { force: true });
    take();
  }
  try {
    return fn();
  } finally {
    fs.rmSync(mergeLockFile, { force: true });
  }
}

function opMerge(ctx, [id]) {
  const { L } = ctx;
  const intBranch = L.integrationBranch || integrationBranchName(ctx);
  const integration = worktreeOfBranch(ctx.root, intBranch);
  if (!integration) fail('integration worktree missing');
  findTask(ctx, id);
  return withMergeLock(integration, () => mergeUnderLock(ctx, id, intBranch, integration));
}

// Why the merge in progress in `integration` still needs its verify command and suite, or null when
// they would only repeat the helper's own verify of the task: the same command on the same files. An
// equal tree covers committed content only, so the two worktrees are compared on disk as well, and packages
// installed before a dependency changed in this run count as a difference (only `setup`, which runs in
// the integration worktree, follows such a change). Runs after `setup`; every doubt, a failing git
// command included, is a reason. Not compared: the content of ignored files and folders.
function whyCheckAgain(ctx, t, branch, integration, checkCommand) {
  const { L } = ctx;
  const v = t.verifyPassed;
  if (!v || typeof v !== 'object' || typeof v.commit !== 'string' || !COMMIT_RE.test(v.commit) || typeof v.command !== 'string' || typeof v.files !== 'string') {
    return 'no verified commit on record';
  }
  try {
    if (gitOk(ctx.root, 'rev-parse', `refs/heads/${branch}`) !== v.commit) return 'the branch moved after verify';
    if (v.command !== checkCommand) return 'the verify command changed';
    if (L.suite && String(L.suite).trim() !== checkCommand) return 'the suite is not part of verify';
    const merged = gitOk(integration, 'write-tree');
    if (merged !== gitOk(ctx.root, 'rev-parse', `${v.commit}^{tree}`)) return "the merged tree differs from the task's";
    if (gitOk(integration, 'diff', '--name-only')) return 'setup changed tracked files';
    if (L.setup) {
      if (typeof L.startCommit !== 'string' || !COMMIT_RE.test(L.startCommit)) return "the run's start is not on record";
      const changed = gitOk(ctx.root, 'diff', '--name-only', '--no-renames', '-z', L.startCommit, merged).split('\0');
      const dependency = changed.find(p => DEPENDENCY_FILE_RE.test(p));
      if (dependency) return `dependencies changed in this run: ${dependency}`;
    }
    const worktree = taskWorktree(ctx, t);
    if (!worktree || !fs.existsSync(worktree)) return "the task's worktree is gone";
    const checked = filesOnDisk(worktree);
    if (digestOf(checked) !== v.files) return "the task's worktree changed after verify";
    const here = filesOnDisk(integration);
    const differing = [...checked].filter(([p, what]) => here.get(p) !== what).map(([p]) => p);
    if (differing.length) return `files differ from the task's worktree: ${differing.slice(0, 3).join(', ')}`;
    // Ignored entries only the integration worktree has are what `setup` installed or earlier checks left.
    const extra = [...here].filter(([p, what]) => !checked.has(p) && !what.startsWith('ignored ')).map(([p]) => p);
    if (extra.length) return `files only in the integration worktree: ${extra.slice(0, 3).join(', ')}`;
    return null;
  } catch (e) {
    return `could not compare with the verified commit: ${tail(e && e.message).slice(0, 200)}`;
  }
}

function mergeUnderLock(ctx, id, intBranch, integration) {
  const { L } = ctx;
  const t = findTask(ctx, id);
  const branch = taskBranch(ctx, id);
  const inIntegration = () => git(integration, 'merge-base', '--is-ancestor', branch, 'HEAD').status === 0;
  // A repeated call for a task already merged (the engine runs a command again when its relayed
  // answer was lost or altered) changes nothing and answers as the merge did.
  if (t.status === 'merged' && hasBranch(ctx.root, branch) && inIntegration()) {
    return { id, sha: gitOk(integration, 'rev-parse', '--short', 'HEAD'), already: true };
  }
  if (t.status !== 'verified') fail(`${id} is ${t.status}, only verified tasks merge`);

  if (!hasBranch(ctx.root, branch)) fail(`${id}: branch ${branch} does not exist`);
  refuseVerifyCmdChange(ctx, t);

  // Already merged: nothing is merged, so no verify command is needed.
  if (inIntegration()) {
    const sha = gitOk(integration, 'rev-parse', '--short', 'HEAD');
    markMerged(ctx, id, `already in ${intBranch} @ ${sha}`);
    return { id, sha, already: true };
  }

  // A merge an earlier call left half done is undone first. This call holds the merge lock, so no live
  // merge owns it: its process was killed. `merge --abort` puts back what was there before that merge;
  // any other change to tracked files is then refused below, as always.
  if (git(integration, 'rev-parse', '-q', '--verify', 'MERGE_HEAD').status === 0) {
    const aborted = git(integration, 'merge', '--abort');
    if (aborted.status !== 0) fail(`${id}: a half-done merge in ${integration} could not be undone: ${(aborted.stdout + aborted.stderr).trim()}`);
  }
  if (gitOk(integration, 'status', '--porcelain', '--untracked-files=no')) {
    fail(`integration worktree ${integration} has uncommitted changes to tracked files`);
  }
  const checkCommand = baseVerifyCmd(ctx, t);
  const head = gitOk(integration, 'rev-parse', 'HEAD');
  const restore = () => {
    git(integration, 'merge', '--abort');
    git(integration, 'reset', '-q', '--hard', head);
  };

  // After any failed merge the integration worktree is reset to its HEAD.
  const checks = [];
  let checkSkipped = false;
  try {
    const m = run('git', ['merge', '--no-ff', '--no-commit', '-q', branch], integration, { env: { ...process.env, LC_ALL: 'C' } });
    if (m.status !== 0) {
      const output = m.stdout + m.stderr;
      const blockers = untrackedBlockers(output);
      if (blockers.length) fail(`${id}: untracked files in the integration worktree block the merge: ${blockers.slice(0, 5).join(', ')}`, { tail: tail(output) });
      const conflicts = git(integration, 'diff', '--name-only', '--diff-filter=U').stdout.split('\n').filter(Boolean);
      fail(`${id} conflicts with already-merged tasks`, { conflicts, tail: tail(output) });
    }

    const check = (command, passed) => {
      if (!command) return;
      const c = shellCheck(L, command, integration);
      if (!c.ok) fail(`${id}: combined check failed after merging (${command}, exit ${c.code}); merge aborted`, { tail: c.tail });
      checks.push(passed);
    };
    check(L.setup, 'setup passed');
    const why = whyCheckAgain(ctx, t, branch, integration, checkCommand);
    checkSkipped = why === null;
    if (checkSkipped) {
      checks.push(`verify skipped (merged tree is that of ${gitOk(ctx.root, 'rev-parse', '--short', t.verifyPassed.commit)}, which verify passed on)`);
    } else {
      check(checkCommand, `verify passed (not skipped: ${why})`);
      check(L.suite, 'suite passed');
    }

    const title = typeof t.title === 'string' ? t.title : '';
    const commit = git(integration, 'commit', '-q', '-m', `merge ${id}: ${title}`);
    if (commit.status !== 0) fail(`${id}: merge commit failed: ${(commit.stdout + commit.stderr).trim()}`);
  } catch (e) {
    restore();
    throw e;
  }
  // Checks may touch tracked files; the merge commit is what counts.
  if (gitOk(integration, 'status', '--porcelain', '--untracked-files=no')) git(integration, 'reset', '-q', '--hard', 'HEAD');

  const sha = gitOk(integration, 'rev-parse', '--short', 'HEAD');
  markMerged(ctx, id, `merged into ${intBranch} @ ${sha}; checks: ${checks.join(', ')}`);
  return { id, sha, ...(checkSkipped ? { checkSkipped } : {}), ...removeMergedWorktree(ctx, id, branch) };
}

// With the ledger's `removeWorktreeAfterMerge`, a merged task's worktree goes (its build output can be
// gigabytes); the branch stays, so dependants still start from it and `worktree` re-adds it on demand.
// Only a worktree inside `<root>/.claude/worktrees` is removed (`worktreeKept` says "outside
// .claude/worktrees" otherwise, like `cleanup`'s `outside`). A worktree with any uncommitted
// change, tracked or untracked, is kept, and so is one whose status cannot be read or that git refuses to remove (locked): the merge itself has already succeeded, so
// none of these fails the call. Only ignored files (build output, and files ignored by global excludes
// such as a local .env) go with the worktree, without a warning; the removal is a plain
// `git worktree remove`, never `--force`, so git itself also refuses a worktree with changes.
// A remove that fails half way (a file held open: git deletes the rest and the registration, then
// exits non-zero) leaves a plain folder that is no longer a worktree: the task's worktree is cleared
// and the answer carries `worktreeLeftover` (that folder) next to `worktreeRemoved`.
function removeMergedWorktree(ctx, id, branch) {
  if (ctx.L.removeWorktreeAfterMerge !== true) return {};
  const worktree = worktreeOfBranch(ctx.root, branch);
  if (!worktree) return {};
  const keep = reason => {
    updateLedger(ctx, () => {
      const t = findTask(ctx, id);
      t.evidence = appendEvidence(t.evidence, `worktree kept: ${reason}`);
    });
    return { worktreeKept: reason };
  };
  // Only a worktree this tool made (inside <root>/.claude/worktrees) is removed, as `cleanup` does: one
  // a person added by hand elsewhere may hold files that exist nowhere else (an ignored .env).
  const rel = path.relative(realOrSelf(path.join(ctx.root, '.claude', 'worktrees')), realOrSelf(worktree));
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return keep('outside .claude/worktrees');
  const status = git(worktree, 'status', '--porcelain', '--untracked-files=normal');
  if (status.status !== 0) return keep(`git status failed: ${(status.stdout + status.stderr).trim()}`);
  if (status.stdout.trim()) return keep('uncommitted or untracked changes');
  const removed = git(ctx.root, 'worktree', 'remove', worktree);
  if (removed.status !== 0) {
    const output = (removed.stdout + removed.stderr).trim();
    if (worktreeOfBranch(ctx.root, branch)) return keep(`git worktree remove failed: ${output}`);
    updateLedger(ctx, () => {
      const t = findTask(ctx, id);
      t.worktree = null;
      t.evidence = appendEvidence(t.evidence, `worktree partly removed, leftover ${worktree}: ${output}`);
    });
    return { worktreeRemoved: worktree, worktreeLeftover: worktree };
  }
  updateLedger(ctx, () => {
    const t = findTask(ctx, id);
    t.worktree = null;
    t.evidence = appendEvidence(t.evidence, `worktree removed after the merge: ${worktree}`);
  });
  return { worktreeRemoved: worktree };
}

// ---- prs ---------------------------------------------------------------------------------------

function checkPushable(ctx, branch) {
  const refuse = why => fail(`refusing to push ${JSON.stringify(branch)}: ${why}`);
  if (typeof branch !== 'string' || branch === '') refuse('not a branch name');
  if (/[\s:]/.test(branch) || branch.startsWith('-')) refuse('not a well-formed branch name');
  if (git(ctx.root, 'check-ref-format', '--branch', branch).status !== 0) refuse('not a well-formed branch name');
  if (PERMANENT_BRANCHES.includes(branch) || branch === ctx.L.baseBranch) refuse('permanent branch');
  if (branch === integrationBranchName(ctx) || branch === ctx.L.integrationBranch) refuse('the integration branch is never pushed');
  if (!branch.startsWith(`task/${ctx.L.topic}/`)) refuse(`not under task/${ctx.L.topic}/`);
}

// A request may target only baseBranch or a well-formed branch under task/<topic>/.
function checkTarget(ctx, target) {
  if (target === ctx.L.baseBranch) return;
  const refuse = why => fail(`refusing to push a request targeting ${JSON.stringify(target)}: ${why}`);
  if (typeof target !== 'string' || target === '') refuse('not a branch name');
  if (/[\s:]/.test(target) || target.startsWith('-')) refuse('not a well-formed branch name');
  if (git(ctx.root, 'check-ref-format', '--branch', target).status !== 0) refuse('not a well-formed branch name');
  if (!target.startsWith(`task/${ctx.L.topic}/`)) refuse(`neither ${ctx.L.baseBranch} nor under task/${ctx.L.topic}/`);
}

// Merged tasks with prerequisites before dependants, otherwise in ledger order.
function mergedInOrder(L) {
  const byId = new Map(L.tasks.map(t => [t.id, t]));
  const out = [];
  const seen = new Set();
  const visit = t => {
    if (seen.has(t.id)) return;
    seen.add(t.id);
    for (const d of depsOf(t)) if (byId.has(d)) visit(byId.get(d));
    if (t.status === 'merged') out.push(t);
  };
  L.tasks.forEach(visit);
  return out;
}

function forgeCli(envName, fallback) {
  const v = process.env[envName];
  const parts = v ? v.split('|').filter(Boolean) : [fallback];
  return { program: parts[0], lead: parts.slice(1) };
}

function opPrs(ctx) {
  const { root, L } = ctx;
  if (L.prs !== true) fail('prs is false in the ledger; nothing pushed');

  const todo = mergedInOrder(L);
  const plan = [];
  for (const t of todo) {
    if (t.pr) continue;
    const branch = t.branch == null ? taskBranch(ctx, t.id) : t.branch;
    const target = t.base == null ? baseOf(ctx, t) : t.base;
    const push = [branch];
    checkPushable(ctx, branch);
    checkTarget(ctx, target);
    if (target === combinedBase(ctx, t.id)) {
      checkPushable(ctx, target);
      push.push(target);
    }
    plan.push({ t, branch, target, push });
  }

  const originUrl = git(root, 'remote', 'get-url', 'origin').stdout.trim();
  const gitlab = originUrl.includes('gitlab');
  const cli = gitlab ? forgeCli('TASKS_GIT_GLAB', 'glab') : forgeCli('TASKS_GIT_GH', 'gh');
  const label = gitlab ? 'glab mr' : 'gh pr';
  const results = [];

  for (const t of todo) {
    if (t.pr) {
      results.push({ id: t.id, pr: t.pr, skipped: 'exists' });
      continue;
    }
    const { branch, target, push } = plan.find(p => p.t === t);
    for (const b of push) {
      const p = git(root, 'push', '-q', 'origin', `refs/heads/${b}:refs/heads/${b}`);
      if (p.status !== 0) fail(`git push of ${b} failed: ${(p.stdout + p.stderr).trim()}`, { results });
    }

    const title = typeof t.title === 'string' ? t.title : t.id;
    const lines = [`**${t.id}: ${title}**`];
    if (t.acceptance) lines.push('', `Acceptance: ${t.acceptance}`);
    const deps = depsOf(t);
    if (deps.length) {
      lines.push('');
      for (const dep of deps) {
        const d = L.tasks.find(x => x.id === dep);
        lines.push(`Stacked on ${dep} (${(d && d.pr) || 'no request yet'})`);
      }
    }
    const body = lines.join('\n');
    const args = gitlab
      ? ['mr', 'create', '--draft', '--source-branch', branch, '--target-branch', target, '--title', title, '--description', body, '--yes']
      : ['pr', 'create', '--draft', '--head', branch, '--base', target, '--title', title, '--body', body];
    const r = run(cli.program, [...cli.lead, ...args], root);
    const output = (r.stdout + r.stderr).trim();
    const urls = r.stdout.match(/https?:\/\/\S+/g);
    if (r.status !== 0 || !urls) {
      fail(`${label} create failed for ${t.id}: ${output || String(r.error || '')}`, { results });
    }
    const pr = urls[urls.length - 1];
    t.pr = pr;
    updateLedger(ctx, () => {
      findTask(ctx, t.id).pr = pr;
    });
    results.push({ id: t.id, pr: t.pr, target });
  }
  return { results };
}

// ---- cleanup -----------------------------------------------------------------------------------

// Calls that reach a remote while cleanup holds the lock never prompt and never run unbounded.
const CLEANUP_REMOTE_OPTS = { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeout: 2 * 60 * 1000 };

// The state and head sha of a request as the forge reports them: { state: 'merged' | 'open' |
// 'closed' | ..., head }, or { error } when the CLI fails or prints something else.
function forgeRequest(ctx, url) {
  if (!/^https?:\/\/\S+$/.test(url)) return { error: 'the recorded request is not an http(s) URL' };
  const gitlab = git(ctx.root, 'remote', 'get-url', 'origin').stdout.trim().includes('gitlab');
  const cli = gitlab ? forgeCli('TASKS_GIT_GLAB', 'glab') : forgeCli('TASKS_GIT_GH', 'gh');
  const args = gitlab ? ['mr', 'view', url, '-F', 'json'] : ['pr', 'view', url, '--json', 'state,headRefOid'];
  const r = run(cli.program, [...cli.lead, ...args], ctx.root, CLEANUP_REMOTE_OPTS);
  if (r.status !== 0) return { error: (r.stderr || r.stdout || String(r.error || '')).trim() || `exit ${exitCode(r)}` };
  try {
    const o = JSON.parse(r.stdout);
    const state = String(o.state).toLowerCase();
    return { state: state === 'opened' ? 'open' : state, head: gitlab ? o.sha : o.headRefOid };
  } catch {
    return { error: 'unreadable answer' };
  }
}

// cleanup [dry-run]: removes the worktrees and local branches of this ledger's topic whose work is
// confirmed merged, and keeps every other one with a reason. It holds the run lock throughout (no
// takeover), never writes the ledger and never touches remote branches or requests.
function opCleanup(ctx, [mode]) {
  if (mode !== undefined && mode !== 'dry-run') fail(`bad cleanup mode ${JSON.stringify(mode)}: expected dry-run or nothing`);
  const dryRun = mode === 'dry-run';
  const lock = acquireLock(ctx, `cleanup-${process.pid}-${Date.now()}`, false);
  let result;
  try {
    result = cleanupUnderLock(ctx, dryRun);
  } catch (e) {
    try {
      restoreLock(ctx, lock);
    } catch {
      // The original error is what the caller needs to see.
    }
    throw e;
  }
  // What was removed is already gone, so a failed restore is reported with the answer, not instead.
  try {
    restoreLock(ctx, lock);
  } catch (e) {
    const why = e instanceof Failure ? e.message : systemError(e);
    result.warnings = [...(result.warnings || []), `could not restore the run lock ${ctx.lockFile}: ${why}`];
  }
  return result;
}

function cleanupUnderLock(ctx, dryRun) {
  const { root, L } = ctx;
  const warnings = [];
  const prefix = `task/${L.topic}/`;
  const taskRe = /^(T[0-9]+)$/;
  const baseRe = /^(T[0-9]+)-base$/;

  if (git(root, 'remote', 'get-url', 'origin').status === 0) {
    const f = run('git', ['fetch', '-q', 'origin', L.baseBranch], root, CLEANUP_REMOTE_OPTS);
    if (f.status !== 0) warnings.push(`git fetch origin ${L.baseBranch} failed: ${(f.stderr || f.stdout || `exit ${exitCode(f)}`).trim()}`);
  }
  const baseRefs = [`refs/heads/${L.baseBranch}`, `refs/remotes/origin/${L.baseBranch}`].filter(ref => refExists(root, ref));
  const isAncestor = (sha, ref) => git(root, 'merge-base', '--is-ancestor', sha, ref).status === 0;
  const inBase = sha => baseRefs.some(ref => isAncestor(sha, ref));

  const worktreesDir = realOrSelf(path.join(root, '.claude', 'worktrees'));
  const inWorktreesDir = p => {
    const rel = path.relative(worktreesDir, realOrSelf(p));
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  // Every registered worktree, its directory present or not. Cleanup never prunes: a registration
  // whose directory is gone stays an item's worktree, inside .claude/worktrees/ to be removed with
  // it, outside (an unmounted volume, say) to be kept with its branch.
  const all = worktrees(root);
  const mainPath = all.length ? all[0].path : null;

  // Every item: a local branch of this topic in one of the three forms, with its worktree.
  const names = gitOk(root, 'for-each-ref', '--format=%(refname:short)', `refs/heads/${prefix}`).split('\n').filter(Boolean);
  const items = [];
  for (const branch of names) {
    const rest = branch.slice(prefix.length);
    const kind = taskRe.test(rest) ? 'task' : baseRe.test(rest) ? 'base' : rest === 'integration' ? 'integration' : null;
    if (!kind) continue;
    const w = all.find(x => x.branch === branch && fs.existsSync(x.path)) || all.find(x => x.branch === branch);
    const item = { branch, kind, id: kind === 'integration' ? null : rest.replace(/-base$/, ''), worktree: w ? w.path : null };
    item.tip = gitOk(root, 'rev-parse', `refs/heads/${branch}`);
    items.push(item);
  }

  // Worktree safety comes first, whatever the merge state.
  for (const item of items) {
    if (item.worktree === null) continue;
    if (item.worktree === mainPath || !inWorktreesDir(item.worktree)) {
      item.reason = 'outside';
      continue;
    }
    // A missing worktree inside .claude/worktrees/ holds nothing to lose; `git worktree remove`
    // drops its registration.
    if (!fs.existsSync(item.worktree)) continue;
    const st = git(item.worktree, 'status', '--porcelain', '--untracked-files=all');
    if (st.status !== 0) item.reason = `dirty: git status failed: ${(st.stderr || st.stdout).trim()}`;
    else if (st.stdout.trim() !== '') item.reason = 'dirty';
  }

  const requests = new Map(); // pr -> forge answer, so each request is asked about once
  const requestOf = pr => {
    if (!requests.has(pr)) requests.set(pr, forgeRequest(ctx, pr));
    return requests.get(pr);
  };
  const prOf = id => {
    const t = L.tasks.find(x => x.id === id);
    return t && typeof t.pr === 'string' && t.pr ? t.pr : null;
  };

  // Task branches: (a) the tip is in the base, or (b) the request is merged at exactly this tip.
  const confirmed = new Set();
  for (const item of items.filter(x => x.kind === 'task')) {
    let why = null;
    if (!inBase(item.tip)) {
      const pr = prOf(item.id);
      if (!pr) {
        why = `unconfirmed: not in ${L.baseBranch} and no request recorded`;
      } else {
        const req = requestOf(pr);
        if (req.error) why = `unconfirmed: cannot read ${pr}: ${req.error}`;
        else if (req.state === 'open') why = 'pr open';
        else if (req.state !== 'merged') why = `unconfirmed: ${pr} is ${req.state}, not merged`;
        else if (req.head !== item.tip) {
          why = typeof req.head === 'string' && /^[0-9a-f]{40}$/.test(req.head) && isAncestor(req.head, item.tip)
            ? 'unconfirmed: local commits after the merge'
            : 'unconfirmed: the local tip is not the merged head';
        }
      }
    }
    if (why === null) confirmed.add(item.branch);
    if (!item.reason && why) item.reason = why;
  }

  // A -base branch: in the base, or contained in its task's confirmed tip.
  for (const item of items.filter(x => x.kind === 'base')) {
    if (inBase(item.tip)) continue;
    const owner = items.find(x => x.kind === 'task' && x.id === item.id);
    const ok = owner && confirmed.has(owner.branch) && isAncestor(item.tip, owner.tip);
    if (!ok && !item.reason) item.reason = `unconfirmed: not in ${L.baseBranch} nor in a confirmed ${prefix}${item.id}`;
  }

  // The integration branch: in the base, or every task branch left is confirmed and every commit on
  // it that is no merge is in the base, in a confirmed task tip, or in the merged head of a ledger
  // task's request. The merged heads cover tasks whose squash-merged branch an earlier cleanup
  // already removed; a head not present locally covers nothing.
  for (const item of items.filter(x => x.kind === 'integration')) {
    if (inBase(item.tip)) continue;
    const tasks = items.filter(x => x.kind === 'task');
    const allConfirmed = tasks.every(x => confirmed.has(x.branch));
    let own = '';
    if (allConfirmed) {
      const heads = [];
      for (const t of L.tasks) {
        if (typeof t.id !== 'string' || items.some(x => x.kind === 'task' && x.id === t.id)) continue;
        const pr = prOf(t.id);
        if (!pr) continue;
        const req = requestOf(pr);
        if (req.state !== 'merged' || typeof req.head !== 'string' || !/^[0-9a-f]{40}$/.test(req.head)) continue;
        if (git(root, 'cat-file', '-e', `${req.head}^{commit}`).status === 0) heads.push(req.head);
      }
      own = gitOk(root, 'rev-list', '--no-merges', `refs/heads/${item.branch}`, '--not', ...tasks.map(x => x.tip), ...heads, ...baseRefs);
    }
    if ((!allConfirmed || own !== '') && !item.reason) {
      item.reason = allConfirmed
        ? 'unconfirmed: commits on the integration branch that are in no confirmed task'
        : 'unconfirmed: not every task branch is confirmed';
    }
  }

  // An unfinished task starts from its one prerequisite's branch, or from its -base branch, which is
  // made of its prerequisites' branches; its own verify and merge read that base again. The integration
  // branch may go: prepare makes it anew from the start ref, which then holds the merged work.
  for (const item of items) {
    if (item.reason || item.id === null) continue;
    const needing = L.tasks.filter(t => t.status !== 'merged' && (item.kind === 'base' ? t.id === item.id : depsOf(t).includes(item.id)));
    if (needing.length) item.reason = `needed by ${needing.map(t => t.id).join(', ')}`;
  }

  const view = x => ({ branch: x.branch, worktree: x.worktree });
  const removable = items.filter(x => !x.reason).map(view);
  const removed = [];
  const kept = items.filter(x => x.reason).map(x => ({ ...view(x), reason: x.reason }));
  if (!dryRun) {
    for (const item of items.filter(x => !x.reason)) {
      if (item.worktree !== null) {
        const r = git(root, 'worktree', 'remove', item.worktree);
        if (r.status !== 0) {
          kept.push({ ...view(item), reason: `remove failed: ${(r.stderr || r.stdout).trim()}` });
          continue;
        }
      }
      const d = git(root, 'branch', '-D', item.branch);
      if (d.status !== 0) {
        kept.push({ branch: item.branch, worktree: null, reason: `remove failed: ${(d.stderr || d.stdout).trim()}` });
        continue;
      }
      removed.push(view(item));
    }
  }
  return { dryRun, removable, removed, kept, ...(warnings.length ? { warnings } : {}) };
}

// ---- main --------------------------------------------------------------------------------------

const COMMANDS = {
  cleanup: opCleanup,
  finish: opFinish,
  lock: opLock,
  merge: opMerge,
  prepare: opPrepare,
  prs: opPrs,
  status: opStatus,
  sync: opSync,
  task: opTask,
  verify: opVerify,
  worktree: opWorktree,
};

function main(argv) {
  // When the process was created, not when this script began to run: concurrently spawned callers
  // may need very different times to boot.
  const startedAt = Math.floor(Date.now() - process.uptime() * 1000);
  const [cmd, ledgerArg, ...rest] = argv;
  if (!cmd || !ledgerArg) fail(`usage: tasks-git.js <${Object.keys(COMMANDS).join('|')}> <ledger> [args...]`);
  if (!Object.prototype.hasOwnProperty.call(COMMANDS, cmd)) fail(`unknown command ${cmd}`);

  if (ledgerArg.split(/[\\/]/).includes('..')) fail(`ledger path ${ledgerArg} contains a .. segment; refusing it`);
  const ledgerFile = path.resolve(ledgerArg);
  const runsDir = path.dirname(ledgerFile);
  const claudeDir = path.dirname(runsDir);
  if (path.basename(runsDir) !== 'runs' || path.basename(claudeDir) !== '.claude') {
    fail(`ledger ${ledgerFile} is not in <repo>/.claude/runs/`);
  }
  // Every file of the run lives in these two directories; neither may lead elsewhere.
  for (const dir of [claudeDir, runsDir]) {
    const st = lstatOrNull(dir);
    if (st && st.isSymbolicLink()) fail(`ledger directory ${dir} is a symbolic link; refusing it`);
  }
  const root = path.dirname(claudeDir);
  const { L, ledgerBytes } = readLedgerFile(ledgerFile);

  const stem = ledgerFile.replace(/\.json$/, '');
  const ctx = { root, ledgerFile, ledgerBytes, L, startedAt, lockFile: `${stem}.lock`, inboxFile: `${stem}.inbox.jsonl` };
  return COMMANDS[cmd](ctx, rest);
}

let answer;
try {
  answer = { ok: true, ...main(process.argv.slice(2)) };
} catch (e) {
  answer = e instanceof Failure
    ? { ok: false, error: e.message, ...e.extra }
    : { ok: false, error: `unexpected error: ${e && e.message ? e.message : String(e)}` };
}
process.stdout.write(JSON.stringify({ ...answer, ...relayCheck(answer) }) + '\n');
process.exitCode = 0;
