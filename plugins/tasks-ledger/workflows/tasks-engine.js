export const meta = {
  name: 'tasks-engine',
  // A pure literal: the Workflow tool refuses a meta built with any expression (no `+` joins).
  description: 'Runs a tasks-ledger run to completion: one implementer per task in its own worktree, verify.cmd and an independent reviewer per task, local merges into the integration branch, and draft PRs only when the ledger asks for them.',
};

// tasks-engine workflow. The body runs with the injected `args`, `agent`, `phase` and `log`; it has
// no file access, so every ledger and git side effect goes through scripts/tasks-git.js, which an
// "ops" agent runs and whose single JSON answer line it hands back. Every answer line carries a
// check over its payload (`len`, `sum`); an answer the relay shortened or changed fails the check and
// the command is run again.

const AGENT_NAME = /^[A-Za-z0-9:_-]+$/;
const RUN_ID = /^[A-Za-z0-9-]{4,64}$/;
const TASK_ID = /^T[0-9]+$/;
const OPS_ATTEMPTS = 3;
// Ops agents only run one command and copy its answer line back, so they run on a small model at low
// effort; the last attempt runs on OPS_LAST_MODEL in case the small one keeps altering the copy.
const OPS_MODEL = 'haiku';
// The relay's agent type: a Bash-only plugin agent that starts with a fraction of the default workflow
// subagent's context (9k against 40k tokens in a probe on 2026-12-15). `default` in the ledger's
// `agents.relay` or in `args.relayAgent` selects the plain workflow subagent instead.
const RELAY_AGENT = 'tasks-ledger:relay';
const RELAY_DEFAULT = 'default';
// The last relay attempt runs on this model instead of the small one, never on the session model.
const OPS_LAST_MODEL = 'sonnet';
// How many `verify` long ops run at once when the ledger does not say: each runs the project's whole
// check, so parallel tasks verifying together multiply its CPU and memory use.
const DEFAULT_VERIFY_PARALLEL = 1;
// A task may name the model of its implementer (`model`) and reviewer (`reviewModel`); any other
// value (the helper refuses one at load) leaves the agent definition's model.
const TASK_MODELS = ['haiku', 'sonnet', 'opus'];
const modelOf = value => (TASK_MODELS.includes(value) ? { model: value } : {});
// The reviewer runs on the task's `reviewModel`, else on the task's own `model`: a cheap
// implementer's work (and its fix rounds) is never judged by a more expensive model by default.
const reviewModelOf = r => (TASK_MODELS.includes(r.reviewModel) ? r.reviewModel : r.model);
// A rejected review sends the task back to its implementer with the findings at most this many
// times; the next rejection blocks it.
const REVIEW_FIX_ROUNDS = 2;
const OPS_EFFORT = 'low';
// `verify` and `merge` run the repo's verify command (often 30+ minutes) and `prepare` the ledger's setup
// (an install can take many), longer than the Bash tool's 10-minute foreground limit, which killed
// merges half-way. A background Bash job does not help: a
// workflow agent cannot wait for its notification. So these run detached through ops-detach.js (next
// to the helper script), and the ops agent waits for them in slices shorter than the limit.
const LONG_OPS = new Set(['prepare', 'verify', 'merge']);
// Values the helper hands back before they go into prompts and command lines.
const GIT_REF = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]+$/;
// Everything bash still expands inside double quotes, plus control characters (C0, DEL, C1) and the
// Unicode line and paragraph separators.
const UNSAFE_PATH = /["$`\\!]|[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
// Whitespace other than a plain space; `args` paths refuse the space as well.
const OTHER_SPACE = /(?! )\s/;
const STOPPED_MAX = 300;
// How long a successful `sync` keeps the run lock fresh. The runtime throws on reading the clock or
// asking for random numbers, so freshness is tracked with a timer of this length. The lock goes stale
// after six hours and every refresh is an agent call, so 30 minutes keeps a wide margin cheaply.
const REFRESH_MS = 30 * 60 * 1000;

// ---- arguments (all checks happen before the first agent call) ---------------------------------

if (args == null || typeof args !== 'object') throw new Error('args must be an object');

function requirePath(key) {
  const value = args[key];
  // The path is double-quoted on the command line; refuse everything bash still expands there.
  if (typeof value !== 'string' || !value.startsWith('/') || UNSAFE_PATH.test(value) || /\s/.test(value)) {
    throw new Error(`args.${key} must match an absolute path without whitespace or control characters`);
  }
  return value;
}

function checkAgentName(source, key, value, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'string' || !AGENT_NAME.test(value)) {
    throw new Error(`${source}.${key} must match ${AGENT_NAME.source}`);
  }
  return value;
}

const ledgerPath = requirePath('ledger');
const scriptPath = requirePath('script');
if (typeof args.runId !== 'string' || !RUN_ID.test(args.runId)) {
  throw new Error(`args.runId is required and must match ${RUN_ID.source}`);
}
const runId = args.runId;
// `undefined` when not given; the ledger's `agents` object then decides (after prepare).
const implementerArg = checkAgentName('args', 'implementerAgent', args.implementerAgent, undefined);
const reviewerArg = checkAgentName('args', 'reviewerAgent', args.reviewerAgent, undefined);
const relayArg = checkAgentName('args', 'relayAgent', args.relayAgent, undefined);
// The relay's agent type, or null for the plain workflow subagent. Until prepare has answered, only
// `args.relayAgent` can change it; then the ledger's `agents.relay` applies when no argument was given.
const relayTypeOf = name => (name === RELAY_DEFAULT ? null : name);
let relayType = relayTypeOf(relayArg !== undefined ? relayArg : RELAY_AGENT);
// Set once an unknown relay type made the run fall back to the plain workflow subagent; never undone.
let relayFellBack = false;
// A string names the run whose lock may be taken over; any other truthy value takes over any lock.
if (typeof args.takeover === 'string' && !RUN_ID.test(args.takeover)) {
  throw new Error(`args.takeover must match ${RUN_ID.source}`);
}
const takeoverArgs = typeof args.takeover === 'string' ? ['takeover', args.takeover] : args.takeover ? ['takeover'] : [];
// `true`: a failed task does not stop the run. Tasks that do not depend on it keep starting; its
// dependents stay `todo`. Default: the first failure stops new starts and the running tasks finish.
if (args.keepGoing !== undefined && typeof args.keepGoing !== 'boolean') {
  throw new Error('args.keepGoing must be true or false');
}
const keepGoing = args.keepGoing === true;
// Usage limits. When agents stop answering (a subscription's session or weekly limit), the run pauses
// in place: nothing is blocked or written, and a probe agent checks every `limitProbeMinutes` whether
// agents answer again, for at most `limitWaitMinutes` over the whole run (0: stop at once). The cap
// bounds how long the run lock can go without a refresh; after every wait the engine checks that the
// lock still names this run before it writes anything (`lock`), and stops when it does not.
const LIMIT_WAIT_MAX_MIN = 300;
const LIMIT_WAIT_DEFAULT_MIN = 240;
function minutesArg(key, fallback, min, max) {
  const value = args[key];
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`args.${key} must be a number from ${min} to ${max}`);
  }
  return value;
}
const limitWaitMs = minutesArg('limitWaitMinutes', LIMIT_WAIT_DEFAULT_MIN, 0, LIMIT_WAIT_MAX_MIN) * 60 * 1000;
const limitProbeMs = minutesArg('limitProbeMinutes', 15, 1, 60) * 60 * 1000;

// ---- helper calls ------------------------------------------------------------------------------

// Free text (a reason or evidence) goes on the command line double-quoted, reduced to characters
// that have no meaning there.
function quoteText(text, max = 600) {
  const safe = String(text == null ? '' : text)
    .replace(/[^A-Za-z0-9 _.,:;()/@#+=%-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
  return `"${safe || '-'}"`;
}

const isGitRef = value => typeof value === 'string' && GIT_REF.test(value);
// A Windows drive path (`C:/...`) counts as absolute too: that is what git reports for worktrees there.
const isSafePath = value =>
  typeof value === 'string' &&
  (value.startsWith('/') || /^[A-Za-z]:\//.test(value)) &&
  !UNSAFE_PATH.test(value) &&
  !OTHER_SPACE.test(value);

// The first `max` UTF-16 units of `value`, moved back before a surrogate pair the cut would split.
function cut(value, max) {
  let end = Math.min(max, value.length);
  if (end > 0 && end < value.length && /[\ud800-\udbff]/.test(value[end - 1]) && /[\udc00-\udfff]/.test(value[end])) end--;
  return value.slice(0, end);
}

// `result.stopped` is always one line of at most STOPPED_MAX characters.
function oneLine(reason) {
  return cut(String(reason).replace(/\s+/g, ' ').trim(), STOPPED_MAX).trim();
}

const OPS_SCHEMA = {
  type: 'object',
  properties: {
    stdout: {
      type: 'string',
      description: 'The complete standard output of the command, copied verbatim however long it is.',
    },
  },
  required: ['stdout'],
  additionalProperties: false,
};

const detachPath = `${scriptPath.replace(/\/[^/]*$/, '')}/ops-detach.js`;

// The file a detached command writes its output to: next to the ledger, one per helper call (`seq`
// counts this run's long calls), so a repeat after a usage-limit pause finds only its own result.
let longOpSeq = 0;
function detachedOut(command, seq) {
  const [name, , id] = command.split(' ');
  return `${ledgerPath.replace(/\.json$/, '')}.ops-${name}-${String(id || 'run').replace(/[^A-Za-z0-9_-]/g, '')}-${runId}-${seq}.out`;
}

// `repeat`: the command runs again after a usage-limit pause; a long one keeps a finished result.
function opsPrompt(command, repeat = false, out = null) {
  if (out !== null) {
    return [
      'You run one long shell command for an automated workflow and report its output.',
      '',
      'It can take up to two hours, longer than the Bash tool allows, so it runs detached. Step 1: run this',
      'once, in the foreground, with the Bash tool, exactly as written (it prints STARTED, RUNNING or DONE',
      'and returns at once):',
      '',
      `node "${detachPath}" ${repeat ? 'resume' : 'start'} "${out}" "${scriptPath}" ${command}`,
      '',
      'Step 2: run this in the foreground with the Bash tool and a timeout of 600000 ms, exactly as written.',
      'It waits up to 9 minutes. While it prints only PENDING, run it again, as often as needed (that is',
      'expected, not a failure). When it prints NOT RUNNING, stop and answer with that. Never use',
      'run_in_background, never run step 1 twice, never run any other command, and do not try to fix',
      'anything the output reports:',
      '',
      `node "${detachPath}" wait "${out}"`,
      '',
      'Answer with `stdout` set to the complete output of the last step 2 run (the one that did not print',
      'just PENDING), copied verbatim, character for character, however long it is. Do not summarise,',
      'shorten, abridge or truncate it; do not reformat, pretty-print, re-indent or reorder it; do not drop,',
      'rename or add any field; do not add any comment or explanation. Its JSON line ends with a check over',
      'its content (`len` and `sum`): the workflow rejects any copy that differs and runs the command again.',
    ].join('\n');
  }
  return [
    'You run exactly one shell command for an automated workflow and report its output.',
    '',
    'Run the command below once, in the foreground, with the Bash tool, exactly as written. Do not',
    'edit it, do not run any other command before or after it, do not retry it, and do not try to',
    'fix anything it reports. It always exits 0 and prints one JSON line, also on failure.',
    '',
    `node "${scriptPath}" ${command}`,
    '',
    'Answer with `stdout` set to the complete standard output of that one run, copied verbatim,',
    'character for character, however long it is. Do not summarise, shorten, abridge or truncate it;',
    'do not reformat, pretty-print, re-indent or reorder it; do not drop, rename or add any field; do',
    'not add any comment or explanation. The line ends with a check over its content (`len` and',
    '`sum`): the workflow rejects any copy that differs from what the command printed and runs the',
    'command again.',
  ].join('\n');
}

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

// The payload of an answer whose check holds, without the check fields, or null.
function checkedPayload(value) {
  const { len, sum, ...payload } = value;
  if (typeof len !== 'number' || typeof sum !== 'string') return null;
  const check = relayCheck(payload);
  return check.len === len && check.sum === sum ? payload : null;
}

// The answer in a relayed `stdout`: the last line that is a JSON object and whose check holds,
// scanning upward, so a line the relay appended after the sealed answer costs no attempt. Returns
// { payload } for a checked answer, { altered: true } when JSON object lines were found but none
// passed its check, or null when there was no JSON object line at all.
function checkedAnswer(stdout) {
  const lines = String(stdout == null ? '' : stdout).split(/\r?\n/);
  let altered = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line.startsWith('{')) continue;
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      continue; // not JSON; keep looking further up
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const payload = checkedPayload(value);
    if (payload) return { payload };
    altered = true;
  }
  return altered ? { altered: true } : null;
}

let opsChain = Promise.resolve();
let opsQueued = 0; // serialised helper calls running or waiting for their turn
function serialised(fn) {
  opsQueued++;
  const run = opsChain.then(fn, fn);
  opsChain = run.then(
    () => {
      opsQueued--;
    },
    () => {
      opsQueued--;
    }
  );
  return run;
}

// An answer without a check, or one whose check fails, is a failed attempt, never an answer. When every
// attempt failed, `lost` says that nothing is known about what the command did.
async function runOps(command, repeat = false, out = null) {
  const name = command.split(' ')[0];
  let altered = 0;
  for (let attempt = 1; attempt <= OPS_ATTEMPTS; attempt++) {
    let result;
    const typed = relayType === null ? {} : { agentType: relayType };
    // The plugin's relay and the plain subagent get the model per attempt; a custom relay type keeps the
    // model and effort of its own definition.
    const custom = relayType !== null && relayType !== RELAY_AGENT;
    try {
      const sized = custom ? {} : attempt < OPS_ATTEMPTS ? { model: OPS_MODEL, effort: OPS_EFFORT } : { model: OPS_LAST_MODEL };
      result = await agent(opsPrompt(command, repeat, out), { schema: OPS_SCHEMA, ...typed, ...sized });
    } catch (error) {
      const message = String((error && error.message) || error);
      // An agent type this session does not know (an older plugin install, or a custom type that is
      // gone): the run switches to the plain workflow subagent for good, and the attempt is repeated.
      if (typed.agentType !== undefined && !relayFellBack && /agent type .* not found/i.test(message)) {
        relayFellBack = true;
        relayType = null;
        log(`relay agent ${typed.agentType} is not available; using the default workflow subagent for this run`);
        attempt--;
        continue;
      }
      result = null;
      log(`helper call failed (${name}): ${message}`);
    }
    if (result != null) {
      const stdout = typeof result === 'string' ? result : result.stdout;
      const answer = checkedAnswer(stdout);
      if (answer) {
        if (answer.payload) return answer.payload; // an `ok: false` answer is final
        altered++;
        log(`helper answer failed its check (${name}, attempt ${attempt} of ${OPS_ATTEMPTS})`);
      }
    }
  }
  if (altered > 0) {
    return {
      ok: false,
      lost: true,
      error: `helper answer was altered in transit: ${altered} of ${OPS_ATTEMPTS} relayed answers to ${name} failed their check`,
    };
  }
  // No relay answered at all: possibly a usage limit, which `runOpsWaiting` checks with a probe.
  return { ok: false, lost: true, unanswered: true, error: `no answer from the helper after ${OPS_ATTEMPTS} attempts` };
}

// ---- usage limits ------------------------------------------------------------------------------

// Thrown once the run stops waiting for agents (the wait ran out, or the run lock was lost during it):
// the run ends without blocking the task it was driving.
class AgentsUnavailable extends Error {}

// Error text of a usage or rate limit, for an agent call that throws instead of answering null.
const LIMIT_TEXT = /usage limit|rate[ _]limit|\b429\b|hit your .{0,20}limit|limit reached|limit will reset/i;
const PROBE_SCHEMA = {
  type: 'object',
  properties: { ok: { type: 'boolean' } },
  required: ['ok'],
  additionalProperties: false,
};
// The PROOF and BUDGET lines satisfy the dispatch guard when the probe goes to an implementer type.
const PROBE_PROMPT = [
  'Availability check for an automated workflow. Do not run any tool, read any file or start any work:',
  'answer at once with ok set to true. Nothing else is asked of you.',
  'PROOF: none, this is only an availability check',
  'BUDGET: one answer, no tool calls',
].join('\n');

let pauseWait = null; // the shared wait in progress, if any: { key, promise } (promise: true = agents are back)
let pauseReason = null; // why the run paused, while it waits or after it stopped waiting
let waitedMs = 0; // timer time waited so far over the whole run
let limitExhausted = false; // the run stopped waiting: nothing new starts, running tasks pause
let lockLost = false; // another run took the lock during a wait: nothing is written any more
let lockTaken = false; // prepare answered: from then on the run lock names this run
let pauses = 0; // waits started so far

// The agent type and model a probe stands for: a wait for one kind does not prove another kind answers
// (a subscription has per-model weekly limits).
const kindOf = options => JSON.stringify([(options && options.agentType) || null, (options && options.model) || null]);

// Whether an agent of this kind answers now. Only `null` or a limit error counts as unavailable; any
// other error (a hook that refuses the call, an unknown agent type) is a failure of its own, so the
// call that triggered the probe keeps its old outcome instead of waiting for hours.
async function probe(options) {
  const { schema, label, ...rest } = options || {};
  try {
    return (await agent(PROBE_PROMPT, { ...rest, schema: PROBE_SCHEMA, label: 'availability probe' })) != null;
  } catch (error) {
    return !LIMIT_TEXT.test(String((error && error.message) || error));
  }
}

const minutes = ms => Math.round(ms / 60000);

// Before anything is written after a wait: does the run lock still name this run? Run directly, not
// through the serialised helper path, which may hold a call that waits for this very wait.
async function lockStillHeld() {
  // Before prepare has answered this run holds no lock yet; a repeated prepare accepts its own.
  if (!lockTaken) return true;
  const answer = await runOps(opsLine('lock', [runId]));
  if (answer.ok) return answer.held === true ? true : String(answer.holder || 'none');
  if (answer.unanswered) return null; // agents gone again: keep waiting
  log(`lock check after the wait failed: ${answer.error || 'unknown error'}; continuing`);
  return true;
}

async function waitLoop(options) {
  log(`${pauseReason}; pausing in place, probing every ${minutes(limitProbeMs)} min for up to ${minutes(limitWaitMs - waitedMs)} more min`);
  while (waitedMs < limitWaitMs) {
    const slice = Math.min(limitProbeMs, limitWaitMs - waitedMs);
    await new Promise(resolve => setTimeout(resolve, slice));
    waitedMs += slice;
    if (!(await probe(options))) continue;
    const held = await lockStillHeld();
    if (held === null) continue;
    if (held !== true) {
      lockLost = true;
      limitExhausted = true;
      pauseReason = `${pauseReason}; the run lock went stale during the wait and now names ${cut(held, 64)}, so this run stops without writing`;
      log(pauseReason);
      return false;
    }
    log(`agents answer again after ${minutes(waitedMs)} min of waiting in total; continuing the run`);
    pauseReason = null;
    return true;
  }
  limitExhausted = true;
  pauseReason = `${pauseReason}; agents still unavailable after ${minutes(waitedMs)} min of waiting`;
  log(`${pauseReason}; stopping new work, nothing is blocked`);
  return false;
}

// Where a call stands against the waits, taken right before the call starts.
const pauseMark = () => ({ pauses, waiting: pauseWait !== null });

// Called after a call got no answer. `mark` is pauseMark() from before the call. Returns false when
// the failure was the call's own (no wait began or ran since the call started, and a probe of its
// kind answers at once), true when the call should run again (agents of its kind answer again after a
// wait), and throws AgentsUnavailable once the run stopped waiting. Every caller shares one wait.
async function waitForAgents(options, what, mark) {
  const kind = kindOf(options);
  // A wait that began or ran during the call explains its failure: no probe decides it was its own.
  let interrupted = mark.waiting || mark.pauses !== pauses || pauseWait !== null;
  for (;;) {
    if (limitExhausted) throw new AgentsUnavailable(pauseReason);
    if (pauseWait !== null) {
      const { key, promise } = pauseWait;
      if (!(await promise)) throw new AgentsUnavailable(pauseReason);
      interrupted = true;
      if (key === kind) return true;
      continue; // agents of the wait's kind answer again; check this call's own kind next
    }
    if (await probe(options)) return interrupted;
    if (limitExhausted) throw new AgentsUnavailable(pauseReason);
    if (pauseWait !== null) continue; // a wait began during the probe: join it
    pauses++;
    interrupted = true;
    pauseReason = `agents unavailable at ${what}, most likely a usage limit`;
    if (limitWaitMs - waitedMs <= 0) {
      limitExhausted = true;
      log(`${pauseReason}; ${limitWaitMs === 0 ? 'limitWaitMinutes is 0' : 'the wait budget is used up'}, so the run stops without waiting`);
      throw new AgentsUnavailable(pauseReason);
    }
    const promise = waitLoop(options);
    pauseWait = { key: kind, promise };
    promise.finally(() => {
      if (pauseWait !== null && pauseWait.promise === promise) pauseWait = null;
    });
  }
}

const relayOptions = () => {
  const typed = relayType === null ? {} : { agentType: relayType };
  return relayType !== null && relayType !== RELAY_AGENT ? typed : { ...typed, model: OPS_MODEL, effort: OPS_EFFORT };
};

// A helper call that waits out a usage limit: a command no relay answered runs again once agents answer
// again. Every helper command is safe to repeat; a long one repeated after a wait keeps a result its
// detached run finished during the wait (`ops-detach.js resume`).
// `out`: the detached output file of a long command, when the caller repeats one call (a merge retry
// joins the detached merge its first attempt started); otherwise a fresh one per call. `repeat`: such a
// repeated call keeps a result the first one's detached run left behind.
async function runOpsWaiting(command, out = LONG_OPS.has(command.split(' ')[0]) ? detachedOut(command, ++longOpSeq) : null, repeat = false) {
  for (;;) {
    // Another run took the lock during a wait: this run writes nothing any more.
    if (lockLost) throw new AgentsUnavailable(pauseReason);
    const mark = pauseMark();
    const answer = await runOps(command, repeat, out);
    if (!answer.unanswered) return answer;
    if (!(await waitForAgents(relayOptions(), `helper call ${command.split(' ')[0]}`, mark))) {
      const { unanswered, ...rest } = answer;
      return rest;
    }
    repeat = true;
  }
}

const opsLine = (subcommand, rest) => [subcommand, `"${ledgerPath}"`, ...rest].join(' ');

function ops(subcommand, ...rest) {
  const command = opsLine(subcommand, rest);
  return serialised(() => runOpsWaiting(command));
}

// `verify` runs outside the serialised helper path, at most `verifyParallel` at once (the ledger's
// value from prepare, else DEFAULT_VERIFY_PARALLEL). Waiting does not count as task work: like a
// running verify, it starts no heartbeat, so no `sync` reaches the helper while only verify runs.
let verifyParallel = DEFAULT_VERIFY_PARALLEL;
let verifyRunning = 0;
const verifyWaiters = [];
async function limitedVerify(fn) {
  while (verifyRunning >= verifyParallel) await new Promise(resolve => verifyWaiters.push(resolve));
  verifyRunning++;
  try {
    return await fn();
  } finally {
    verifyRunning--;
    const next = verifyWaiters.shift();
    if (next) next();
  }
}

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

// ---- agent prompts -----------------------------------------------------------------------------

const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['needs_input', 'rejected', 'verified'] },
    acceptance_met: { type: 'boolean' },
    scope_ok: { type: 'boolean' },
    constraints_ok: { type: 'boolean' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          message: { type: 'string' },
          file: { type: 'string' },
          line: { type: 'integer' },
          severity: { type: 'string', enum: ['high', 'medium', 'low'] },
        },
        required: ['message'],
      },
    },
    evidence: { type: 'string' },
  },
  required: ['verdict', 'acceptance_met', 'scope_ok', 'constraints_ok', 'findings', 'evidence'],
};

const list = value => (Array.isArray(value) ? value : value == null || value === '' ? [] : [value]);
const bullets = (items, none) => (items.length ? items.map(x => `- ${x}`).join('\n') : `- ${none}`);
const text = value => (value == null ? '' : String(value).trim());

// The findings of a rejected review, as lines for the implementer, at most 4000 characters.
function reviewFindingsText(review) {
  const lines = list(review.findings)
    .filter(f => f && f.message)
    .map(f => {
      const where = f.file ? ` (${f.file}${Number.isInteger(f.line) ? `:${f.line}` : ''})` : '';
      return `- [${f.severity || 'unrated'}]${where} ${String(f.message)}`;
    });
  const unmet = [
    review.acceptance_met === false ? 'acceptance not met' : '',
    review.scope_ok === false ? 'files outside the scope' : '',
    review.constraints_ok === false ? 'a constraint broken' : '',
  ].filter(Boolean);
  return [
    `Verdict: ${text(review.verdict) || 'none'}${unmet.length ? ` (${unmet.join(', ')})` : ''}`,
    ...(lines.length ? lines : ["- (no findings listed: the reviewer's flags contradict its verdict; check the outcome and constraints again)"]),
    `Reviewer's evidence: ${text(review.evidence) || '(none)'}`,
  ].join('\n').slice(0, 4000);
}

function implementerPrompt(t, place, failure, review = null) {
  const files = list(t.files).map(String);
  const deps = list(t.dependsOn).map(String);
  const parts = [
    `TASK: ${t.id} ${text(t.title)}`,
    '',
    `Worktree: ${place.worktree}`,
    `Branch: ${place.branch} (already checked out there; it starts from ${place.base})`,
    deps.length
      ? `Prerequisites already merged into that start point: ${deps.join(', ')}.`
      : 'This task has no prerequisites.',
    'Work only inside that worktree: cd into it first and never touch the main checkout, another',
    'worktree or the task ledger.',
    '',
    'OUTCOME:',
    text(t.acceptance) || text(t.title),
    '',
    'PROOF:',
    `Run \`${text(t.proof)}\` in the worktree and include its output in your final report. Then run`,
    'the command in `.claude/verify.cmd` there; it must pass before you finish.',
    '',
    'CONSTRAINTS:',
    `- Change only files matching: ${files.length ? files.join(', ') : '(no files declared; change nothing)'}`,
    bullets(list(t.constraints).map(String), 'no further constraints'),
    '- Do not weaken, skip or delete existing tests or checks to make them pass.',
    '',
    'DELIVERABLE:',
    `One or more commits on ${place.branch} in the worktree, with a clean working tree at the end`,
    '(no uncommitted or untracked files). Never push, never merge, never open a PR, never switch',
    'branches. Report the files changed, the proof output, the commit hash and what is unverified.',
    '',
    'BUDGET:',
    `${text(t.budget)}. When the budget runs out, stop and report what blocks you.`,
    '',
    'ESCALATION:',
    'Stop and report instead of guessing when the change needs files outside the scope above, a',
    'schema or migration change, auth or payment code, or when the task is ambiguous.',
  ];
  if (place.dirty === true) parts.push('', 'UNFINISHED WORK:', 'The worktree holds uncommitted changes from an earlier, interrupted attempt (a usage limit or a crash). Check `git status` and `git diff` there first: keep and finish what serves the outcome, drop the rest.');
  if (failure) {
    parts.push(
      '',
      'PREVIOUS ATTEMPT:',
      'Your earlier work in this worktree failed the workflow\'s verification. Fix it in the same',
      'worktree and commit again. Verification output:',
      '```',
      String(failure).slice(-4000),
      '```'
    );
  }
  if (review) {
    parts.push(
      '',
      'REVIEW FINDINGS:',
      'An independent reviewer rejected the work already committed in this worktree. Fix every finding',
      'in the same worktree and commit again. A finding that needs a file outside the scope or contradicts',
      'the outcome above is escalated (stop and report), never worked around by loosening a check.',
      reviewFindingsText(review)
    );
  }
  return parts.join('\n');
}

function reviewerPrompt(t, place, diffBase, verifyTail) {
  const files = list(t.files).map(String);
  return [
    `Review task ${t.id} of a tasks-ledger run: ${text(t.title)}`,
    '',
    `The change is in the git worktree ${place.worktree} on branch ${place.branch}.`,
    `Inspect it there, read-only: \`git -C "${place.worktree}" log --oneline "${diffBase}..HEAD"\` and`,
    `\`git -C "${place.worktree}" diff "${diffBase}...HEAD"\`. Do not edit, commit, push or merge anything.`,
    '',
    'The workflow already re-ran `.claude/verify.cmd` in that worktree and it passed. Output tail:',
    '```',
    text(verifyTail).slice(-2000) || '(no output)',
    '```',
    '',
    `Acceptance: ${text(t.acceptance) || '(none given)'}`,
    `Proof the implementer had to run: ${text(t.proof) || '(none given)'}`,
    `Files scope: ${files.length ? files.join(', ') : '(none declared)'}`,
    'Constraints:',
    bullets(list(t.constraints).map(String), 'none beyond the files scope'),
    '',
    'Answer with:',
    '- acceptance_met: the diff fully meets the acceptance;',
    '- scope_ok: every changed file matches the files scope;',
    '- constraints_ok: every constraint holds;',
    '- findings: each problem with a message, and file, line and severity (high, medium, low) where known;',
    '- evidence: what you checked and what you saw, briefly;',
    '- verdict: `verified` only when acceptance_met, scope_ok and constraints_ok are all true and no',
    '  finding is high; `needs_input` when the task cannot be judged without a human; otherwise',
    '  `rejected`.',
  ].join('\n');
}

// ---- run ---------------------------------------------------------------------------------------

phase('prepare');
let prepared;
try {
  prepared = await ops('prepare', runId, ...takeoverArgs);
} catch (error) {
  if (!(error instanceof AgentsUnavailable)) throw error;
  // Nothing has started; a prepare whose answer was lost may have taken the lock for this run id.
  const stoppedBefore = oneLine(`paused before the start: ${error.message}; resume with /tasks-run resume`);
  return {
    blocked: [],
    cleanup: null,
    integration: null,
    ledger: ledgerPath,
    limitWaitedMinutes: minutes(waitedMs),
    locked: lockLost,
    pauseNote: quoteText(stoppedBefore),
    paused: true,
    pausedTasks: [],
    pauses,
    prs: null,
    results: [],
    runId,
    stopped: stoppedBefore,
    waiting: [],
  };
}
lockTaken = prepared.ok === true;
if (!prepared.ok) {
  return {
    locked: Boolean(prepared.locked),
    results: [],
    stopped: oneLine(`prepare failed: ${prepared.error || 'unknown error'}`),
  };
}

// At most this many tasks run at once. An older helper's answer has no `maxParallel`: the default.
const maxParallel = Number.isInteger(prepared.maxParallel) && prepared.maxParallel >= 1 ? prepared.maxParallel : 3;
if (Number.isInteger(prepared.verifyParallel) && prepared.verifyParallel >= 1) verifyParallel = prepared.verifyParallel;

// What the helper warned about (a failed fetch, overlapping files, inbox lines left behind), each once:
// nothing that stops the run, but the user has to hear of it.
const WARNINGS_MAX = 20;
const warnings = [];
function noteWarnings(answer) {
  for (const w of list(answer.warnings).map(oneLine)) {
    if (!w || warnings.includes(w) || warnings.length >= WARNINGS_MAX) continue;
    warnings.push(w);
    log(`warning: ${w}`);
  }
}
noteWarnings(prepared);

const tasks = new Map(); // id -> ledger task, in ledger order
const results = [];
let stopped = null;
let prsResult = null;
// Tasks that can never start, in the order they were learned. They are blocked once, when learned,
// and named at the end, but they are no failure of the run: the other tasks keep running.
const badIds = []; // task ids not of the form T<n>
const needAcceptance = []; // ids of tasks with `needsAcceptance: true`
// id -> note of every task set aside. Filled synchronously when an answer reports the task, before
// any further `await`, so `ready` never lets a scheduling step start one.
const aside = new Map();

// Why a task can never start, or null. The helper refuses ledgers with invalid ids; this is the
// second line of defence. The summary's `needsAcceptance` also covers a title-only task without
// proof or budget; `driveTask` checks the dispatch record fetched before a task starts again.
function asideNote(t) {
  if (!TASK_ID.test(t.id)) return 'invalid task id: not of the form T<n>';
  if (t.status !== 'todo' && t.status !== 'verified') return null;
  if (t.needsAcceptance === true) return 'needs acceptance';
  return null;
}

// Sets a task aside from a later answer (its dispatch record), as `learn` does.
function setAsideLate(t, note) {
  if (aside.has(t.id)) return;
  aside.set(t.id, note);
  needAcceptance.push(t.id);
}

// Adds the tasks not known yet and returns them; a known task is never removed or overwritten.
function learn(listed) {
  const added = [];
  for (const t of list(listed)) {
    if (!t || typeof t !== 'object') continue;
    const id = typeof t.id === 'string' ? t.id : String(t.id);
    if (tasks.has(id)) continue;
    const known = { ...t, id };
    tasks.set(id, known);
    const note = asideNote(known);
    if (note !== null) {
      aside.set(id, note);
      (TASK_ID.test(id) ? needAcceptance : badIds).push(id);
    }
    added.push(known);
  }
  return added;
}
const initialTasks = learn(prepared.tasks);

// Blocks a task set aside when it was learned, ready or not, and returns whether it did. `block`
// makes no `status` call for an id that may not reach a command line.
async function setAside(t) {
  if (!aside.has(t.id)) return false;
  await block(t, aside.get(t.id), false);
  return true;
}

// Agent types: `args` first, then the ledger's `agents` object, then the defaults. A ledger value
// passes the same rule as an argument; an invalid one starts no agent and stops the run.
const ledgerAgents = prepared.agents && typeof prepared.agents === 'object' ? prepared.agents : {};
let implementerType = 'tasks-ledger:task-implementer';
let reviewerType = 'tasks-ledger:reviewer';
let agentsError = null;
try {
  implementerType = implementerArg !== undefined
    ? implementerArg
    : checkAgentName('agents', 'implementer', ledgerAgents.implementer, implementerType);
  reviewerType = reviewerArg !== undefined
    ? reviewerArg
    : checkAgentName('agents', 'reviewer', ledgerAgents.reviewer, reviewerType);
  if (relayArg === undefined && !relayFellBack) {
    relayType = relayTypeOf(checkAgentName('agents', 'relay', ledgerAgents.relay, RELAY_AGENT));
  } else if (relayArg === undefined && ledgerAgents.relay != null) {
    log(`the ledger's relay agent ${cut(String(ledgerAgents.relay), 64)} is ignored after the fallback to the default workflow subagent`);
  }
} catch (error) {
  agentsError = error.message;
}

// `failure` false: the task is set aside and does not count as the run's first failure.
function finishTask(t, status, note, failure = true) {
  t.status = status;
  results.push({ id: t.id, status, note });
  log(`${t.id} ${status}: ${note}`);
  if (failure && status !== 'merged' && stopped === null) stopped = `${t.id} ${status}: ${note}`;
}

// `reviewed`: a review blocked the task, so the helper records the branch head it judged; a restart
// of that unchanged head goes to the implementer, never straight back to review.
async function block(t, note, failure = true, reviewed = false) {
  if (TASK_ID.test(t.id)) {
    const answer = await ops('status', t.id, 'blocked', quoteText(note), ...(reviewed ? ['reviewed'] : []));
    // The merge landed and only its answer was lost: the ledger says so, and the work is in place.
    if (answer.merged === true) return finishTask(t, 'merged', `merged (its answer was lost: ${note})`);
    if (!answer.ok) note = `${note} (ledger not updated: ${answer.error || 'no answer'})`;
  }
  finishTask(t, 'blocked', note, failure);
}

// A merge that failed for a passing reason (no answer from the helper, a merge an earlier call left
// half done) is run once more: a repeated merge is safe. A conflict, a failed combined check, files
// in the way or a relay that keeps altering answers fail again the same way, so they are not retried.
const mergeRetryable = answer =>
  !answer.conflicts &&
  !/combined check failed|untracked files|conflicts with|altered in transit/.test(String(answer.error || '')) &&
  !answer.locked;

async function merge(t) {
  // Both attempts share one detached output file, so the retry joins a merge that is still running.
  const command = opsLine('merge', [t.id]);
  const out = detachedOut(command, ++longOpSeq);
  let merged = await serialised(() => runOpsWaiting(command, out));
  if (!merged.ok && mergeRetryable(merged)) {
    log(`${t.id}: merge failed (${merged.error || 'unknown error'}); trying once more`);
    merged = await serialised(() => runOpsWaiting(command, out));
  }
  if (!merged.ok) return block(t, `merge failed: ${merged.error || 'unknown error'}`);
  finishTask(t, 'merged', `merged @ ${merged.sha || '?'}${merged.checkSkipped === true ? ', combined check skipped' : ''}`);
}

// Answers { ok: true, tail }, { ok: false, error, output } for work that failed, or { lost } when no
// usable answer came back. That says nothing about the work, so no implementer is sent to fix it: the
// call is made once more, on the same detached output file, so it joins a verify that still runs and
// keeps a result nobody fetched.
async function verify(t) {
  const command = opsLine('verify', [t.id]);
  const out = detachedOut(command, ++longOpSeq);
  let answer = await limitedVerify(() => runOpsWaiting(command, out));
  if (answer.lost) {
    log(`${t.id}: ${answer.error}; asking for the verification once more`);
    answer = await limitedVerify(() => runOpsWaiting(command, out, true));
  }
  if (answer.lost) return { ok: false, lost: `verification gave no usable answer: ${answer.error}` };
  if (answer.ok) return { ok: true, tail: answer.tail };
  const output = [answer.error, answer.tail, list(answer.dirty).join('\n')].filter(Boolean).join('\n');
  return { ok: false, error: answer.error || 'verify failed', output };
}

// The task's full dispatch record (title, acceptance, proof, budget, constraints, files), fetched
// through the checked relay right before the task is dispatched, or { error }.
async function fetchRecord(t) {
  const answer = await ops('task', t.id);
  if (!answer.ok) return { error: answer.error || 'unknown error' };
  const record = answer.task;
  if (!record || typeof record !== 'object' || Array.isArray(record) || record.id !== t.id) {
    return { error: `the helper returned no record for ${t.id}` };
  }
  return { record };
}

async function driveTask(t) {
  if (t.status === 'verified') {
    // resumed: reviewed in an earlier run, so no record is fetched and no agent starts
    log(`${t.id} started: verified in an earlier run, merging`);
    return merge(t);
  }

  const fetched = await fetchRecord(t);
  if (fetched.error) return block(t, `could not read the task record: ${fetched.error}`);
  // The record decides what the agents are told; the summary only scheduled the task.
  const r = { ...fetched.record, id: t.id };
  log(`${t.id} started: ${text(r.title)}`);
  if (r.needsAcceptance === true || (!text(r.acceptance) && (!text(r.proof) || !text(r.budget)))) {
    setAsideLate(t, 'needs acceptance');
    return block(t, 'needs acceptance', false);
  }
  if (!text(r.proof) || !text(r.budget)) return block(t, 'not dispatchable: the task has no proof or no budget');

  const place = await ops('worktree', t.id);
  if (!place.ok) return block(t, `worktree failed: ${place.error || 'unknown error'}`);
  // The helper reports Windows worktree paths (`C:\...`) with backslashes; prompts and checks use
  // forward slashes. Only a drive path is converted: a backslash anywhere else stays unsafe.
  if (typeof place.worktree === 'string' && /^[A-Za-z]:\\/.test(place.worktree)) {
    place.worktree = place.worktree.split('\\').join('/');
  }
  if (!isSafePath(place.worktree)) return block(t, 'worktree failed: the helper returned an unsafe worktree path');
  if (!isGitRef(place.branch)) return block(t, 'worktree failed: the helper returned an invalid branch name');
  if (!isGitRef(place.base)) return block(t, 'worktree failed: the helper returned an invalid base ref');
  const diffBase = place.base.startsWith('task/') ? place.base : prepared.start || place.base;

  // A restarted task whose branch already has commits that no review has judged yet is verified
  // first: when it passes, the work is done and only the review is missing, so no implementer runs.
  let checked = null;
  let failure = null;
  const unreviewed =
    Number.isInteger(place.commits) && place.commits > 0 && typeof place.head === 'string' && place.head !== place.reviewedHead;
  if (unreviewed) {
    const pre = await verify(t);
    if (pre.ok) {
      log(`${t.id}: the branch already passes verification; going straight to review`);
      checked = pre;
    } else if (pre.lost) {
      return block(t, pre.lost);
    } else {
      failure = pre.output;
    }
  }

  // The implementer, then verification, with one more implementer attempt on a failed verification.
  // Answers { ok: true, tail } or { note } for the block. `reviewed` carries the findings of a
  // rejected review into the prompt.
  const implementAndVerify = async (verifyFailure, reviewed) => {
    if ((await runAgent(implementerPrompt(r, place, verifyFailure, reviewed), { agentType: implementerType, ...modelOf(r.model) })) == null) {
      return { note: 'the implementer did not finish' };
    }
    place.dirty = false; // that implementer dealt with what an interrupted attempt had left
    let done = await verify(t);
    if (done.lost) return { note: done.lost };
    if (!done.ok) {
      log(`${t.id}: verification failed (${done.error}); one more implementer attempt`);
      if ((await runAgent(implementerPrompt(r, place, done.output, reviewed), { agentType: implementerType, ...modelOf(r.model) })) == null) {
        return { note: `the implementer did not finish its retry after: ${done.error}` };
      }
      done = await verify(t);
      if (done.lost) return { note: done.lost };
      if (!done.ok) return { note: `verification failed twice: ${done.error}` };
    }
    return done;
  };

  if (checked === null) {
    const first = await implementAndVerify(failure, null);
    if (first.note) return block(t, first.note);
    checked = first;
  }

  // A rejected review goes back to the implementer with its findings, up to REVIEW_FIX_ROUNDS times.
  // `needs_input` asks a human, so it blocks at once.
  let review = null;
  for (let round = 0; ; round++) {
    review = await runAgent(reviewerPrompt(r, place, diffBase, checked.tail), {
      agentType: reviewerType,
      schema: REVIEW_SCHEMA,
      ...modelOf(reviewModelOf(r)),
    });
    if (review == null || typeof review !== 'object') return block(t, 'the reviewer did not finish');
    const consistent =
      review.verdict === 'verified' &&
      review.acceptance_met === true &&
      review.scope_ok === true &&
      review.constraints_ok === true &&
      !list(review.findings).some(f => f && f.severity === 'high');
    if (consistent) break;
    let note = 'review inconsistent';
    if (review.verdict !== 'verified') {
      const findings = list(review.findings)
        .map(f => (f && f.message ? String(f.message) : ''))
        .filter(Boolean)
        .join('; ');
      note = `review ${review.verdict || 'without verdict'}: ${findings || text(review.evidence) || 'no details'}`;
    }
    if (review.verdict === 'needs_input' || round >= REVIEW_FIX_ROUNDS) return block(t, note, true, true);
    log(`${t.id}: ${note}; fix round ${round + 1} of ${REVIEW_FIX_ROUNDS}`);
    const fixed = await implementAndVerify(null, review);
    // block(.., failure, reviewed = true): the helper records the task branch's head as it is now.
    // That is the rejected head if the fix round committed nothing, else the fix round's unreviewed
    // commits; either way a restart of that unchanged head goes to the implementer, not to review.
    if (fixed.note) return block(t, `${fixed.note} (fix round ${round + 1} after: ${note})`, true, true);
    checked = fixed;
  }

  const marked = await ops('status', t.id, 'verified', quoteText(`review verified: ${text(review.evidence)}`, 2000));
  if (!marked.ok) return block(t, `could not record verified: ${marked.error || 'unknown error'}`);
  t.status = 'verified';
  return merge(t);
}

const running = new Map(); // id -> promise

function ready(t) {
  if (aside.has(t.id)) return false; // set aside: never ready, also while its `status` call runs
  if (t.status !== 'todo' && t.status !== 'verified') return false;
  if (!list(t.dependsOn).every(d => tasks.has(d) && tasks.get(d).status === 'merged')) return false;
  for (const id of running.keys()) if (globListsOverlap(tasks.get(id).files, t.files)) return false;
  return true;
}

// The `started` line, with the task's title, is logged by driveTask once the record is fetched; the
// scheduling summary carries no title.
// A task cut off by the end of the wait for agents is paused, not blocked: no ledger write, its ledger
// status stays (`in_progress` turns back into `todo` at the next prepare, `verified` is merged then).
const pausedIds = [];
function pauseTask(t, error) {
  if (pausedIds.includes(t.id)) return;
  pausedIds.push(t.id);
  results.push({ id: t.id, status: 'paused', note: String((error && error.message) || error) });
  log(`${t.id} paused: agents unavailable`);
}

function start(t) {
  const promise = driveTask(t)
    .catch(error => (error instanceof AgentsUnavailable ? pauseTask(t, error) : block(t, `unexpected error: ${(error && error.message) || error}`)))
    .catch(error => (error instanceof AgentsUnavailable ? pauseTask(t, error) : finishTask(t, 'blocked', `unexpected error: ${(error && error.message) || error}`)))
    .finally(() => running.delete(t.id));
  running.set(t.id, promise);
}

// Lock freshness: `refreshDue` is true until a `sync` succeeds, and again once the refresh timer,
// armed for REFRESH_MS by every successful `sync`, fires. At most one refresh timer is armed, and
// one is always armed while a refresh is due after a failed `sync` or once a task agent started.
let refreshDue = true;
let refreshTimer = null;
let syncing = null; // the `sync` in progress, if any; it settles without rejecting
let heartbeat = null; // the heartbeat refresh in progress, if any; it never rejects
let taskAgents = 0; // implementer and reviewer calls in progress
let runEnded = false; // set once the main loop is over: no timer is armed and no heartbeat starts

function armRefreshTimer() {
  if (refreshTimer !== null) clearTimeout(refreshTimer);
  refreshTimer = runEnded ? null : setTimeout(onRefreshTimer, REFRESH_MS);
}

// Arms the timer when a refresh is due and none is armed, so a due refresh is always attempted.
function keepRefreshTimer() {
  if (refreshDue && refreshTimer === null) armRefreshTimer();
}

function stopRefreshTimer() {
  if (refreshTimer !== null) clearTimeout(refreshTimer);
  refreshTimer = null;
}

// Waits until no `sync` is in progress.
async function syncIdle() {
  while (syncing !== null) await syncing;
}

// The `sync` arguments: the run id, then the ids this run already knows, which the helper leaves out
// of its answer. `learn` skips a known id anyway, so the answer only has to carry new tasks, and a
// heartbeat answer stays short instead of listing the whole ledger for the relay to copy every time.
function syncArgs() {
  const known = [...tasks.keys()].filter(id => TASK_ID.test(id));
  return known.length > 0 ? [runId, 'known', known.join(',')] : [runId];
}

// Returns whether the `sync` succeeded. `label` names a failure in the log. A `sync` is in progress
// from the moment its helper call is made (at once when the serialised helper path is idle, else when
// its turn comes) until its answer has been taken in; the helper path never runs two at once.
async function syncTasks(label = 'sync') {
  let release;
  const settled = new Promise(resolve => {
    release = resolve;
  });
  if (opsQueued === 0) syncing = settled;
  let answer = null;
  let added = [];
  try {
    // The run id lets the helper refresh the lock only while it still names this run.
    answer = await serialised(() => {
      syncing = settled;
      return runOpsWaiting(opsLine('sync', syncArgs()));
    });
    if (answer.ok) {
      refreshDue = false;
      armRefreshTimer();
      // `learn` sets unstartable tasks aside before the first `await` below.
      added = learn(answer.tasks);
      noteWarnings(answer);
    }
  } finally {
    if (syncing === settled) syncing = null;
    release();
    // A failed `sync` leaves the refresh due; the timer makes sure it is attempted again.
    if (!answer || !answer.ok) keepRefreshTimer();
  }
  if (!answer.ok) {
    log(`${label} failed: ${answer.error || 'unknown error'}`);
    return false;
  }
  for (const t of added) await setAside(t);
  return true;
}

// The refresh timer fired: the lock is due for a refresh. While an implementer or reviewer is in
// progress, the heartbeat refreshes it straight away; otherwise the next agent boundary does.
function onRefreshTimer() {
  refreshTimer = null;
  refreshDue = true;
  if (runEnded || taskAgents === 0 || heartbeat !== null) return;
  heartbeat = beat().finally(() => {
    heartbeat = null;
  });
}

// A `sync` already in progress is awaited first and makes the heartbeat unnecessary when it
// succeeded. A failed heartbeat is logged and retried after REFRESH_MS while agents keep running; it
// never ends the run.
async function beat() {
  try {
    // No `await` between the last check and the start of the `sync`, so no other refresh slips in.
    while (syncing !== null) await syncing;
    if (!refreshDue || runEnded || taskAgents === 0) return;
    await syncTasks('lock refresh');
  } catch (error) {
    log(`lock refresh failed: ${(error && error.message) || error}`);
  }
  keepRefreshTimer();
}

// Keeps the run lock fresh at an agent boundary, only while a refresh is due. A `sync` already in
// progress is awaited first, so a boundary never doubles it. A failed refresh is only logged.
async function refreshLock() {
  while (syncing !== null) await syncing;
  if (!refreshDue) return;
  try {
    await syncTasks();
  } catch (error) {
    log(`lock refresh failed: ${(error && error.message) || error}`);
  }
}

const INTERRUPTED_NOTE = [
  'INTERRUPTED EARLIER:',
  'An earlier attempt at this step was cut off because agents became unavailable (most likely a usage',
  'limit). The worktree may already hold part of that work, committed or not: check `git status` and',
  '`git log` there first and continue from it instead of starting over.',
].join('\n');

// An implementer or reviewer agent, with a lock refresh right before it starts and right after it
// returns (also when it throws). An agent that gives no answer while agents are unavailable (a usage
// limit) is run again, with INTERRUPTED_NOTE, once they answer again; `null` only when a probe shows
// the failure was the agent's own.
async function runAgent(prompt, options) {
  let interrupted = false;
  for (;;) {
    await refreshLock();
    // Once the run stopped waiting (or lost its lock), no further task agent starts.
    if (limitExhausted || lockLost) throw new AgentsUnavailable(pauseReason);
    taskAgents++;
    keepRefreshTimer();
    let result;
    // Taken right before the call: a lock refresh in `finally` may itself wait out a whole pause.
    const mark = pauseMark();
    try {
      result = await agent(interrupted ? `${prompt}\n\n${INTERRUPTED_NOTE}` : prompt, options);
    } catch (error) {
      if (!LIMIT_TEXT.test(String((error && error.message) || error))) throw error;
      result = null;
    } finally {
      taskAgents--;
      await refreshLock();
    }
    if (result != null) return result;
    if (!(await waitForAgents(options, `${options && options.schema ? "a reviewer" : "an implementer"} call`, mark))) return null;
    interrupted = true;
  }
}

// A `start` from prepare is checked once, before any task agent runs. An invalid one stops the run
// and blocks every task it would otherwise drive. Tasks that can never start are set aside first,
// in the same pass in ledger order.
const badStart = prepared.start != null && !isGitRef(prepared.start);
const startReason = badStart ? `prepare returned an invalid start ref ${cut(JSON.stringify(String(prepared.start)), 80)}` : null;
if (badStart) stopped = startReason;
try {
  for (const t of initialTasks) {
    if (await setAside(t)) continue;
    if (badStart && (t.status === 'todo' || t.status === 'verified')) await block(t, startReason);
  }
} catch (error) {
  // The wait for agents ran out: the main loop below starts nothing and the run ends paused.
  if (!(error instanceof AgentsUnavailable)) throw error;
}

if (agentsError !== null) stopped = stopped === null ? agentsError : `${agentsError}; ${stopped}`;

phase('run tasks');
try {
  while (!badStart && agentsError === null) {
    // Inside this loop `stopped` is only set by a failed task (badStart and agentsError never enter it).
    // Once the wait for agents ran out, nothing new starts and the running tasks pause.
    if (limitExhausted && running.size === 0) break;
    if (!limitExhausted && (stopped === null || keepGoing)) {
      // `running` grows inside this loop, so two tasks that become ready together never overlap, and
      // no more than `maxParallel` start; a task waiting for a free slot starts when one frees up.
      for (const t of tasks.values()) if (running.size < maxParallel && !running.has(t.id) && ready(t)) start(t);
    }
    if (running.size > 0) {
      await Promise.race(running.values());
      await syncTasks(); // also refreshes the run lock
      continue;
    }
    if (stopped !== null && !keepGoing) break;
    await syncTasks();
    if (![...tasks.values()].some(ready)) break;
  }
} catch (error) {
  if (!(error instanceof AgentsUnavailable) && stopped === null) stopped = `unexpected error: ${(error && error.message) || error}`;
  await Promise.allSettled(running.values());
}
// No timer outlives the run, and no `sync` runs once `prs` or `finish` may start.
runEnded = true;
stopRefreshTimer();
if (heartbeat !== null) await heartbeat;
await syncIdle();
stopRefreshTimer();

const idsWith = status => [...tasks.values()].filter(t => t.status === status).map(t => t.id);
const waiting = idsWith('todo');
const blocked = idsWith('blocked');
// Tasks set aside are named here, each exactly once and before any other reason; no other reason
// names them, since they are neither a failure nor unfinished work.
// A run stopped by the end of the wait for agents says so first; its unfinished tasks are not failures.
if (limitExhausted) {
  const others = stopped === null ? '' : `; before that: ${stopped}`;
  stopped = `paused: ${pauseReason}; resume with /tasks-run resume${others}`;
}
if (stopped === null) {
  const unfinished = [...tasks.values()]
    .filter(t => t.status !== 'merged' && !aside.has(t.id))
    .map(t => `${t.id} ${t.status}`);
  if (unfinished.length) stopped = `unfinished tasks: ${unfinished.join(', ')}`;
}
const shownId = id => (/^[A-Za-z0-9._-]+$/.test(id) ? id : JSON.stringify(id));
const asideReasons = needAcceptance.map(id => `${id} needs acceptance`);
if (badIds.length) asideReasons.push(`invalid task ids: ${badIds.map(shownId).join(', ')}`);
if (asideReasons.length) stopped = [...asideReasons, ...(stopped === null ? [] : [stopped])].join('; ');

phase('finish');
if (stopped === null && !limitExhausted && prepared.prs === true) {
  try {
    const prs = await ops('prs');
    prsResult = list(prs.results);
    if (!prs.ok) stopped = `prs failed: ${prs.error || 'unknown error'}`;
  } catch (error) {
    // The wait for agents ran out here: the tasks are merged, and a resume opens the PRs.
    if (!(error instanceof AgentsUnavailable)) throw error;
    stopped = `paused: ${pauseReason}; resume with /tasks-run resume`;
  }
}
if (stopped !== null) stopped = oneLine(stopped);

// The run id comes last, so the helper removes the lock only while it still names this run. A
// finished run passes an empty reason, which the helper stores as `null` (`stopReason`).
// A paused run tries its `finish` once more without a wait: when no relay answers, the ledger keeps
// `running` and the lock, and the next prepare still resumes it cleanly.
const pausedBeforeFinish = limitExhausted; // then `stopped` already says so
let finished;
try {
  if (lockLost) throw new AgentsUnavailable('the run lock now belongs to another run, so the ledger was left to it');
  finished = stopped === null
    ? await ops('finish', 'finished', '""', runId)
    : await ops('finish', limitExhausted ? 'paused' : 'stopped', quoteText(stopped), runId);
} catch (error) {
  if (!(error instanceof AgentsUnavailable)) throw error;
  finished = {
    ok: false,
    error: lockLost ? error.message : `no agent could record the end of the run in the ledger; its lock still names ${runId}`,
  };
}
// The wait ran out at `finish` itself: the run ends paused too.
if (limitExhausted && !pausedBeforeFinish) stopped = oneLine(`paused: ${pauseReason}${stopped === null ? '' : `; ${stopped}`}`);
// A refused `finish` leaves the ledger's run status as it was, so the run did not complete: the
// reason says so, after any earlier one, and a lock now held by another run is reported as `locked`.
let locked = false;
if (!finished.ok) {
  locked = finished.locked === true || lockLost;
  const why = `finish failed: ${finished.error || 'unknown error'}`;
  log(why);
  stopped = oneLine(stopped === null ? why : `${stopped}; ${why}`);
}

// A finished run says when `/tasks-run cleanup` can remove what it left behind. Right after the run
// nothing has landed yet (the PRs are open, or the integration branch is not merged), so a dry run
// here would keep every item; the engine never runs cleanup itself.
let cleanup = null;
if (finished.ok && stopped === null) {
  cleanup = prepared.prs === true
    ? 'after the PRs merge: /tasks-run cleanup'
    : 'after the integration branch is merged: /tasks-run cleanup';
}

return {
  blocked,
  cleanup,
  integration: prepared.integration,
  ledger: ledgerPath,
  limitWaitedMinutes: minutes(waitedMs),
  locked,
  // The reason, already quoted for a command line: the skill passes it to `finish paused` as is.
  pauseNote: limitExhausted ? quoteText(stopped) : null,
  paused: limitExhausted,
  pausedTasks: pausedIds,
  pauses,
  prs: prsResult,
  results,
  runId,
  stopped,
  waiting,
  warnings,
};
