#!/usr/bin/env node
// Runs a long tasks-git.js command (prepare, verify, merge: often 30+ minutes) detached from the calling shell, so the
// Bash tool's 10-minute limit cannot kill it half-way, and waits for it in slices shorter than that limit.
//   node ops-detach.js start <out> <script> [args...]  runs `node <script> args...` detached; stdout and stderr go
//                                                      to <out>, <out>.done holds its exit code once it ends
//   node ops-detach.js resume <out> <script> [args...] as start, but keeps a result that is already there (the
//                                                      engine's repeat of a command after a usage-limit pause)
//   node ops-detach.js wait <out>                      waits up to 9 minutes; prints <out> when done, else PENDING
// While the command runs, its runner touches <out>.beat every few seconds and removes it once <out>.done is written.
// `start` creates the heartbeat exclusively: while one exists and is fresh it prints RUNNING and starts nothing, so a
// retried ops agent, or two starts at the same moment, never run a merge twice at once. A stale heartbeat (its
// runner is gone) is renamed aside and the exclusive create tried once more; a fresh one is never removed. `wait` prints
// NOT RUNNING when there is neither a result nor a fresh heartbeat (the runner died, or `start` never ran), and it
// consumes a result it prints, so an answer is never handed out twice or to a later call.
'use strict';
const fs = require('node:fs');
const { spawn } = require('node:child_process');

const WAIT_MS = 9 * 60 * 1000;
const POLL_MS = 5000;
const BEAT_MS = 5000;
// A heartbeat older than this means the runner is gone (machine restart, killed process).
const STALE_MS = 60 * 1000;

const [mode, out, ...rest] = process.argv.slice(2);
const starting = mode === 'start' || mode === 'resume';
if (!out || (!starting && mode !== 'wait') || (starting && !rest.length)) {
  console.log('usage: ops-detach.js start|resume <out> <script> [args...] | wait <out>');
  process.exit(1);
}
const done = `${out}.done`;
const beat = `${out}.beat`;

function beating() {
  try {
    return Date.now() - fs.statSync(beat).mtimeMs < STALE_MS;
  } catch {
    return false;
  }
}

// Creates the heartbeat exclusively; returns its inode (a string) or null when it already exists.
function createBeat() {
  try {
    const fd = fs.openSync(beat, 'wx');
    try {
      return String(fs.fstatSync(fd, { bigint: true }).ino);
    } finally {
      fs.closeSync(fd);
    }
  } catch (e) {
    if (e.code === 'EEXIST') return null;
    throw e;
  }
}

// Moves a stale heartbeat out of the way. What was moved is checked to be the stale file that was looked at:
// a heartbeat another start created in the meantime is linked back (never over a newer one) and counts as fresh.
function moveStaleBeat() {
  let seen;
  try {
    seen = fs.statSync(beat, { bigint: true });
  } catch {
    return true;
  }
  if (Date.now() - Number(seen.mtimeMs) < STALE_MS) return false;
  const aside = `${beat}.stale-${process.pid}-${Date.now()}`;
  try {
    fs.renameSync(beat, aside);
  } catch {
    return true;
  }
  const moved = fs.statSync(aside, { bigint: true });
  if (moved.ino !== seen.ino || moved.dev !== seen.dev) {
    try {
      fs.linkSync(aside, beat);
      fs.rmSync(aside, { force: true });
    } catch (e) {
      // EEXIST: a newer heartbeat is already in place. Without hard links, rename it back unless one is.
      if (e.code === 'EEXIST') fs.rmSync(aside, { force: true });
      else if (!fs.existsSync(beat)) fs.renameSync(aside, beat);
    }
    return false;
  }
  fs.rmSync(aside, { force: true });
  return true;
}

// `resume`: the command finished while nobody waited for it (the engine was paused by a usage limit), so
// its result is kept for the next `wait` instead of running the command again.
if (mode === 'resume' && fs.existsSync(done)) {
  console.log('DONE');
  process.exit(0);
}

if (starting) {
  let ino = createBeat();
  if (ino === null && moveStaleBeat()) ino = createBeat();
  if (ino === null) {
    console.log('RUNNING');
    process.exit(0);
  }
  for (const f of [out, done]) fs.rmSync(f, { force: true });
  fs.writeFileSync(out, '');
  // A small node parent, detached from this shell, opens <out> itself (file descriptors are not inherited by
  // number on Windows), runs the command, keeps the heartbeat fresh and writes the marker when it exits.
  const runner = [
    "const fs=require('node:fs');",
    `const fd=fs.openSync(${JSON.stringify(out)},'a');`,
    `const touch=()=>{try{const t=new Date();fs.utimesSync(${JSON.stringify(beat)},t,t);}catch{}};`,
    `const timer=setInterval(touch,${BEAT_MS});`,
    // The heartbeat is removed only while it is still the one this start created.
    `const end=code=>{clearInterval(timer);fs.writeFileSync(${JSON.stringify(done)},String(code));` +
      `try{if(String(fs.statSync(${JSON.stringify(beat)},{bigint:true}).ino)===${JSON.stringify(ino)})fs.rmSync(${JSON.stringify(beat)});}catch{}};`,
    `const c=require('node:child_process').spawn(process.execPath,${JSON.stringify(rest)},{stdio:['ignore',fd,fd],windowsHide:true});`,
    "c.on('error',e=>{fs.writeSync(fd,String(e)+'\\n');end('error');});",
    "c.on('exit',code=>end(code));",
  ].join('');
  const child = spawn(process.execPath, ['-e', runner], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  console.log(`STARTED ${child.pid}`);
  process.exit(0);
}

const deadline = Date.now() + WAIT_MS;
let recheck = false;
(function poll() {
  if (fs.existsSync(done)) {
    const text = fs.readFileSync(out, 'utf8');
    // The heartbeat is the runner's to remove: one present now may already belong to a new start.
    for (const f of [out, done]) fs.rmSync(f, { force: true });
    process.stdout.write(text);
    return;
  }
  if (!beating() && !recheck) {
    // After a machine sleep the runner needs a moment to touch the heartbeat again: look once more.
    recheck = true;
    setTimeout(poll, BEAT_MS * 2);
    return;
  }
  if (!beating()) {
    console.log('NOT RUNNING');
    return;
  }
  recheck = false;
  if (Date.now() > deadline) {
    console.log('PENDING');
    return;
  }
  setTimeout(poll, POLL_MS);
})();
