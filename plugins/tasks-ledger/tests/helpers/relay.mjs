// Test helper for the relay check on helper answers. The check is computed here independently of
// the scripts under test: standard FNV-1a 32-bit over the UTF-16LE bytes of the canonical text,
// through Buffer, where the scripts hash code units by hand.
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function fnv1a32(bytes) {
  let h = 0x811c9dc5;
  for (const byte of bytes) h = Number((BigInt((h ^ byte) >>> 0) * 0x01000193n) & 0xffffffffn);
  return h.toString(16).padStart(8, '0');
}

// The check fields of `payload`: the length of its canonical text and the hash of that text.
export function checkOf(payload) {
  const canonical = JSON.stringify(payload);
  return { len: canonical.length, sum: fnv1a32(Buffer.from(canonical, 'utf16le')) };
}

// The answer line the helper prints for `payload`.
export const sealed = payload => JSON.stringify({ ...payload, ...checkOf(payload) });

const filled = value => typeof value === 'string' && value.trim() !== '';
const SUMMARY_KEYS = ['id', 'status', 'dependsOn', 'files', 'branch', 'base', 'worktree', 'pr', 'resumeVerified'];

// The scheduling summary the helper lists for a task: no title, acceptance, proof, budget or
// constraints, and `needsAcceptance` also true for a title-only task without proof or budget.
export function summaryOf(t) {
  if (!t || typeof t !== 'object' || Array.isArray(t)) return t;
  const o = {};
  for (const k of SUMMARY_KEYS) if (Object.prototype.hasOwnProperty.call(t, k)) o[k] = t[k];
  o.needsAcceptance = t.needsAcceptance === true || (!filled(t.acceptance) && (!filled(t.proof) || !filled(t.budget)));
  return o;
}

// A fake helper relay for engine tests: `reply(op, id, answer)` is what an ops agent hands back.
// Tasks listed in an answer are kept as full records and listed as summaries, the way the helper
// lists them; a plain `{ ok: true }` answer to `task <id>` becomes that task's record.
export function fakeRelay() {
  const records = new Map();
  const listed = tasks =>
    tasks.map(t => {
      if (t && typeof t === 'object' && typeof t.id === 'string' && !records.has(t.id)) records.set(t.id, t);
      return summaryOf(t);
    });
  return (op, id, answer) => {
    let a = answer;
    if (op === 'task' && a && a.ok === true && !Object.prototype.hasOwnProperty.call(a, 'task')) {
      a = records.has(id) ? { ok: true, task: { ...records.get(id) } } : { ok: false, error: `no task ${id}` };
    }
    if (a && Array.isArray(a.tasks)) a = { ...a, tasks: listed(a.tasks) };
    return { stdout: sealed(a) };
  };
}

// The helper command line an ops prompt runs (`verify "<ledger>" T1`), from either prompt form: the
// plain one (`node "<script>" <command>`) or the detached one for long commands
// (`node "<ops-detach.js>" start "<out>" "<script>" <command>`).
export function opsCommand(prompt) {
  const detached = prompt.match(/node "[^"]*" (?:start|resume) "[^"]*" "[^"]*" (.*)\n/);
  return detached ? detached[1] : prompt.match(/node "[^"]*" (.*)\n/)[1];
}

// The engine run against a fake helper, shared by the relay tests. The engine path is resolved here,
// not imported from git-sandbox.mjs, which imports this file.
const ENGINE = fileURLToPath(new URL('../../workflows/tasks-engine.js', import.meta.url));
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const body = readFileSync(ENGINE, 'utf8').replace(/^export\s+/m, '');
export const GOOD_REVIEW = { verdict: 'verified', acceptance_met: true, scope_ok: true, constraints_ok: true, findings: [], evidence: 'ok' };

// Runs the engine against a fake helper. `records` are the ledger tasks: prepare lists their summary
// and `task <id>` returns the record. `answers` overrides the payload per subcommand (a function of
// the parts after the ledger path and of the call count). `relay(op, n, line)` turns the sealed
// answer line of the n-th call of `op` into the stdout the ops agent hands back (default: as is).
// `taskAgent(prompt, options)`, when given, answers every implementer and reviewer call instead of
// the canned answers, so a test can hold agents open and count them. `opsGate(options)` runs before
// every relay call and may throw, as the runtime does for an unknown agent type. A relay call is
// told apart from a task agent by its answer schema (`stdout`), whatever its agent type. A usage-limit
// probe (answer schema with only `ok`) goes to `probeAgent(options, n)`, which answers by default; its
// calls are in `probes`, not in `prompts`.
export async function runEngine(records, { answers = {}, relay = (_op, _n, line) => line, taskAgent, extraArgs = {}, opsGate = () => {}, probeAgent = () => ({ ok: true }) } = {}) {
  const run = new AsyncFunction('args', 'agent', 'phase', 'log', body);
  const opsLines = [];
  const prompts = [];
  const logs = [];
  const counts = {};
  const byId = new Map(records.map(r => [r.id, r]));
  const canned = {
    prepare: () => ({ ok: true, start: 'abc123', integration: '/tmp/int', prs: false, tasks: records.map(summaryOf) }),
    task: id => (byId.has(id) ? { ok: true, task: byId.get(id) } : { ok: false, error: `no task ${id}` }),
    worktree: id => ({ ok: true, worktree: `/tmp/wt-${id}`, branch: `task/t/${id}`, base: 'main' }),
    verify: () => ({ ok: true, tail: 'ok' }),
    merge: () => ({ ok: true, sha: 'def456' }),
    sync: () => ({ ok: true, tasks: [] }),
    lock: () => ({ ok: true, held: true, holder: 'test1' }),
    finish: () => ({ ok: true, runStatus: 'finished', tasks: records.map(summaryOf) }),
    ...answers,
  };
  const probes = [];
  const agent = async (prompt, options) => {
    const props = options && options.schema && options.schema.properties;
    if (props && Object.keys(props).join() === 'ok') {
      probes.push(options);
      return probeAgent(options, probes.length, prompt);
    }
    if (!(options.schema && options.schema.properties && 'stdout' in options.schema.properties)) {
      prompts.push(prompt);
      if (taskAgent) return taskAgent(prompt, options);
      return /^TASK: /.test(prompt) ? 'done' : GOOD_REVIEW;
    }
    opsGate(options);
    const line = opsCommand(prompt);
    opsLines.push(line);
    const [op, , ...rest] = line.replace(/"/g, '').replace(/ known \S+$/, '').split(' '); // known ids: rev 19
    counts[op] = (counts[op] || 0) + 1;
    opsCalls.push({ op, prompt, options });
    const payload = canned[op] ? await canned[op](...rest, counts[op]) : { ok: true };
    return { stdout: relay(op, counts[op], sealed(payload), payload) };
  };
  const opsCalls = [];
  const args = { ledger: '/tmp/ledger.json', script: '/tmp/tasks-git.js', runId: 'test1', ...extraArgs };
  const result = await run(args, agent, () => {}, message => logs.push(message));
  return { result, opsLines, opsCalls, prompts, probes, logs, counts };
}
