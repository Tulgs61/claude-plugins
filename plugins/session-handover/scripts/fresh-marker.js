#!/usr/bin/env node
'use strict';
// One-shot marker for the /fresh skill.
//
// As a command, `node fresh-marker.js [--handover <file>] [dir]` arms the marker for the repository
// containing `dir` (default: the process working directory; the fresh skill passes no directory, and
// the marker is then armed under the root with symlinks resolved). With `--handover`, it arms only when
// the root's HANDOVER.md is that very file, and exits 3 otherwise. A usage error exits 2. As a module, it gives the SessionStart hook the
// helpers it needs to locate and judge a marker. Built-in modules only, no child processes.
//
// The marker lives in os.tmpdir(), which other local users may be able to write to, so it is written
// atomically with mode 0600 and the reader treats it as untrusted input.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MARKER_MAX_AGE_MS = 12 * 60 * 60 * 1000;
const IS_WIN = process.platform === 'win32';

// Lexical normalisation: absolute, no trailing separator, symlinks left alone.
function normalizeRoot(root) {
  let p = path.resolve(String(root));
  if (IS_WIN) p = p.toLowerCase();
  return p;
}

function markerName(root) {
  const hash = crypto.createHash('sha256').update(normalizeRoot(root)).digest('hex').slice(0, 16);
  return `claude-fresh-${hash}.json`;
}

function markerPath(root) {
  return path.join(os.tmpdir(), markerName(root));
}

function findRoot(dir) {
  const start = path.resolve(String(dir));
  let d = start;
  for (;;) {
    try {
      fs.lstatSync(path.join(d, '.git'));
      return d;
    } catch {
      // keep walking up
    }
    const up = path.dirname(d);
    if (up === d) return start;
    d = up;
  }
}

function currentUid() {
  return typeof process.getuid === 'function' ? process.getuid() : null;
}

// An omitted or undefined uid means the current user; only an explicit null disables the checks.
// A marker with a second hard link is never trusted.
function markerTrusted(stat, uid) {
  if (uid === undefined) uid = currentUid();
  if (!stat || typeof stat.isFile !== 'function' || !stat.isFile()) return false;
  if (typeof stat.nlink === 'number' && stat.nlink !== 1) return false;
  if (uid === null) return true;
  if (stat.uid !== uid) return false;
  return (Number(stat.mode) & 0o022) === 0;
}

function markerFresh(createdAt, now = Date.now()) {
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) return false;
  if (typeof now !== 'number' || !Number.isFinite(now)) return false;
  const age = now - createdAt;
  return age >= 0 && age < MARKER_MAX_AGE_MS;
}

// Writes `body` under a random name in the same directory, then renames it over `target`.
// rename() replaces a symlink at the target instead of following it.
function writeMarkerFile(target, body) {
  const dir = path.dirname(target);
  const tmp = path.join(dir, `.${path.basename(target)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  let fd;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    if (!IS_WIN) fs.fchmodSync(fd, 0o600);
    fs.writeSync(fd, body);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, target);
  } catch (err) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

// Arms the single marker for `root`. It holds only `createdAt`; the hook works out the spellings of the
// root itself. Returns the marker path.
function armMarker(root, now = Date.now()) {
  const target = markerPath(root);
  writeMarkerFile(target, JSON.stringify({ createdAt: now }) + '\n');
  return target;
}

// The root with symlinks resolved, in the operating system's canonical spelling (on macOS this also
// corrects letter case); the plain resolution when that is unavailable, else the root itself.
function resolvedRoot(root) {
  if (typeof fs.realpathSync.native === 'function') {
    try {
      return fs.realpathSync.native(root);
    } catch {
      // fall back to the plain resolution
    }
  }
  try {
    return fs.realpathSync(root);
  } catch {
    return root;
  }
}

// The process working directory, spelled as the shell knows it: $PWD when it names the same directory
// as process.cwd() (which has symlinks resolved), so the root matches the hook's lexical findRoot().
function workingDir() {
  const cwd = process.cwd();
  const pwd = process.env.PWD;
  if (pwd && path.isAbsolute(pwd) && pwd !== cwd) {
    try {
      const a = fs.statSync(pwd);
      const b = fs.statSync(cwd);
      if (a.dev === b.dev && a.ino === b.ino) return pwd;
    } catch {
      // fall back to process.cwd()
    }
  }
  return cwd;
}

// Whether two paths name the same file, by device and inode (as `test -ef` decides). BigInt stats, so
// large NTFS file ids keep their precision; where a file system reports no inode (0), the resolved
// real paths decide, compared without case on Windows.
function sameFile(a, b) {
  let sa;
  let sb;
  try {
    sa = fs.statSync(a, { bigint: true });
    sb = fs.statSync(b, { bigint: true });
  } catch {
    return false;
  }
  if (!sa.isFile() || !sb.isFile()) return false;
  if (sa.ino !== 0n && sb.ino !== 0n) return sa.dev === sb.dev && sa.ino === sb.ino;
  const real = p => {
    const r = fs.realpathSync.native(p);
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  try {
    return real(a) === real(b);
  } catch {
    return false;
  }
}

// `[--handover <file>] [dir]`: with --handover, the marker is armed only when <root>/HANDOVER.md is
// that very file; otherwise nothing is written and the exit code is 3.
// The flag may come before or after the directory; anything else (an unknown option, a second
// directory) is a usage error, so the identity check can never be dropped by a reordered command.
function parseArgs(argv) {
  let handover = null;
  let dir;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--handover') {
      if (handover !== null) return { error: '--handover given twice' };
      if (typeof argv[i + 1] !== 'string' || argv[i + 1] === '') return { error: '--handover needs a path' };
      handover = argv[++i];
    } else if (a.startsWith('-')) {
      return { error: `unknown option ${a}` };
    } else if (dir === undefined) {
      dir = a;
    } else {
      return { error: `unexpected argument ${a}` };
    }
  }
  return { handover, dir };
}

function main(argv) {
  const args = parseArgs(argv);
  if (args.error) {
    process.stderr.write(`fresh-marker: ${args.error}\n`);
    return 2;
  }
  const dir = path.resolve(args.dir || workingDir());
  let st;
  try {
    st = fs.statSync(dir);
  } catch (err) {
    process.stderr.write(`fresh-marker: cannot access ${dir}: ${err.message}\n`);
    return 1;
  }
  if (!st.isDirectory()) {
    process.stderr.write(`fresh-marker: not a directory: ${dir}\n`);
    return 1;
  }
  const root = findRoot(dir);
  if (args.handover !== null) {
    const own = path.join(root, 'HANDOVER.md');
    let ownStat;
    try {
      ownStat = fs.statSync(own);
    } catch (err) {
      process.stderr.write(`fresh-marker: ${own} cannot be read (${err.code || err.message}): no marker armed\n`);
      return 3;
    }
    if (!ownStat.isFile()) {
      process.stderr.write(`fresh-marker: ${own} is not a regular file: no marker armed\n`);
      return 3;
    }
    if (!sameFile(own, path.resolve(args.handover))) {
      process.stderr.write(`fresh-marker: ${own} is not the file ${args.handover}: no marker armed\n`);
      return 3;
    }
  }
  try {
    // Without a directory argument exactly one marker is armed, under the root with symlinks resolved, whatever
    // spelling the working directory has. The hook looks under both spellings, so it finds it either way.
    const target = armMarker(args.dir ? root : resolvedRoot(root));
    process.stdout.write(`fresh marker armed for ${root} (${target})\n`);
    return 0;
  } catch (err) {
    process.stderr.write(`fresh-marker: could not arm the marker for ${root}: ${err.message}\n`);
    return 1;
  }
}

module.exports = {
  MARKER_MAX_AGE_MS,
  markerPath,
  markerName,
  findRoot,
  markerTrusted,
  markerFresh,
  armMarker,
  resolvedRoot,
  currentUid,
  sameFile,
};

if (require.main === module) process.exitCode = main(process.argv.slice(2));
