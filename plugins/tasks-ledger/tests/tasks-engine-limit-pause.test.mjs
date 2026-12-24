// Usage limits: when agents stop answering (a subscription's session or weekly limit), the engine
// pauses in place instead of blocking tasks, probes until agents answer again and picks the interrupted
// call up; when the wait runs out it ends paused, with nothing blocked, so a resume starts clean.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runEngine } from './helpers/relay.mjs';

const MINUTE = 60 * 1000;
const GUARD = fileURLToPath(new URL('../hooks/dispatch-guard.js', import.meta.url));
const drain = async () => {
  for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
};

const task = id => ({
  id,
  title: `task ${id}`,
  acceptance: `acceptance ${id}`,
  proof: 'true',
  budget: '5 turns',
  files: [`src/${id}/**`],
  dependsOn: [],
  status: 'todo',
});
const implementerPrompts = prompts => prompts.filter(p => /^TASK: /.test(p));
const statusOf = (result, id) => result.results.filter(r => r.id === id).map(r => r.status);
const blockedWrites = opsLines => opsLines.filter(l => /^status \S+ T\d+ blocked/.test(l));
const LIMIT_ERROR = () => {
  throw new Error('API Error: usage limit reached');
};

// Runs the engine with mocked timers, moving them a minute at a time until the run returns.
async function timed(records, options, maxMinutes = 2000) {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let settled = false;
    let value;
    let failure;
    runEngine(records, options).then(
      v => {
        settled = true;
        value = v;
      },
      e => {
        settled = true;
        failure = e;
      }
    );
    for (let i = 0; i < maxMinutes && !settled; i++) {
      await drain();
      if (settled) break;
      mock.timers.tick(MINUTE);
    }
    await drain();
    assert.ok(settled, `the run returned within ${maxMinutes} mocked minutes`);
    if (failure) throw failure;
    return value;
  } finally {
    mock.timers.reset();
  }
}

test('an implementer cut off by a usage limit waits, runs again with a note and the task merges', async () => {
  const state = { down: false };
  const run = await timed([task('T1')], {
    taskAgent: prompt => {
      if (state.down) return null;
      if (/^TASK: /.test(prompt) && !/INTERRUPTED EARLIER/.test(prompt)) {
        state.down = true; // the limit hits during the first implementer
        return null;
      }
      return /^TASK: /.test(prompt) ? 'done' : { verdict: 'verified', acceptance_met: true, scope_ok: true, constraints_ok: true, findings: [], evidence: 'ok' };
    },
    opsGate: () => state.down && LIMIT_ERROR(),
    probeAgent: (_options, n) => {
      if (n >= 3) state.down = false; // the third probe finds agents back
      return state.down ? null : { ok: true };
    },
  });
  const { result, prompts, opsLines, logs } = run;
  assert.deepEqual(statusOf(result, 'T1'), ['merged']);
  assert.equal(blockedWrites(opsLines).length, 0, 'nothing was blocked');
  const impl = implementerPrompts(prompts);
  assert.equal(impl.length, 2, 'the implementer ran again');
  assert.match(impl[1], /INTERRUPTED EARLIER:/);
  assert.equal(result.paused, false);
  assert.equal(result.pauses, 1);
  assert.equal(result.limitWaitedMinutes, 30, 'two probe intervals of 15 minutes');
  assert.equal(result.stopped, null);
  assert.ok(opsLines.some(l => /^lock "\/tmp\/ledger\.json" test1$/.test(l)), 'the lock is checked before anything is written again');
  assert.ok(logs.some(l => /pausing in place/.test(l)));
  assert.ok(logs.some(l => /agents answer again after 30 min/.test(l)));
});

test('the wait runs out: the run ends paused, the task is not blocked and no further task starts', async () => {
  const state = { down: false };
  const { result, prompts, opsLines } = await timed([task('T1'), { ...task('T2'), dependsOn: ['T1'] }], {
    extraArgs: { limitWaitMinutes: 30 },
    taskAgent: () => {
      state.down = true;
      return null;
    },
    opsGate: () => state.down && LIMIT_ERROR(),
    probeAgent: () => null,
  });
  assert.equal(result.paused, true);
  assert.deepEqual(result.pausedTasks, ['T1']);
  assert.deepEqual(statusOf(result, 'T1'), ['paused']);
  assert.deepEqual(result.blocked, []);
  assert.deepEqual(result.waiting.sort(), ['T1', 'T2']);
  assert.equal(blockedWrites(opsLines).length, 0);
  assert.equal(implementerPrompts(prompts).length, 1);
  assert.equal(result.limitWaitedMinutes, 30);
  assert.match(result.stopped, /^paused: agents unavailable at an implementer call, most likely a usage limit; agents still unavailable after 30 min/);
  assert.match(result.stopped, /finish failed: no agent could record the end of the run in the ledger; its lock still names test1/);
  assert.equal(result.runId, 'test1');
});

test('only the implementer model is limited: the relay records the run as paused', async () => {
  const { result, opsLines } = await timed([task('T1')], {
    extraArgs: { limitWaitMinutes: 30 },
    taskAgent: () => null,
    probeAgent: options => (options.agentType === 'tasks-ledger:task-implementer' ? null : { ok: true }),
  });
  assert.equal(result.paused, true);
  assert.equal(blockedWrites(opsLines).length, 0);
  const finish = opsLines.filter(l => /^finish /.test(l));
  assert.equal(finish.length, 1);
  assert.match(finish[0], /^finish "\/tmp\/ledger\.json" paused "paused: agents unavailable at an implementer call/);
  assert.doesNotMatch(result.stopped, /finish failed/);
});

test('a probe that answers at once keeps the old outcome: the implementer did not finish, the task blocks', async () => {
  const { result, probes, opsLines } = await timed([task('T1')], { taskAgent: () => null });
  assert.deepEqual(statusOf(result, 'T1'), ['blocked']);
  assert.equal(blockedWrites(opsLines).length, 1);
  assert.equal(probes.length, 1);
  assert.equal(result.pauses, 0);
  assert.equal(result.limitWaitedMinutes, 0);
  assert.equal(result.paused, false);
});

test('a probe refused by a hook is no usage limit: no wait, the task blocks as before', async () => {
  const { result } = await timed([task('T1')], {
    taskAgent: () => null,
    probeAgent: () => {
      throw new Error('PreToolUse:Agent hook error: Blocked dispatch');
    },
  });
  assert.deepEqual(statusOf(result, 'T1'), ['blocked']);
  assert.equal(result.pauses, 0);
});

test('a relay outage during verify waits, then repeats verify keeping a result that finished meanwhile', async () => {
  const state = { down: false, verifies: 0 };
  const { result, opsCalls, opsLines } = await timed([task('T1')], {
    opsGate: options => {
      if (state.down) LIMIT_ERROR();
      return options;
    },
    answers: {
      verify: () => {
        state.verifies++;
        if (state.verifies === 1) {
          state.down = true;
          return { ok: true, tail: 'lost' };
        }
        return { ok: true, tail: 'ok' };
      },
    },
    relay: (op, n, line) => (op === 'verify' && n === 1 ? null : line),
    probeAgent: (_options, n) => {
      if (n >= 2) state.down = false;
      return state.down ? null : { ok: true };
    },
  });
  assert.deepEqual(statusOf(result, 'T1'), ['merged']);
  assert.equal(blockedWrites(opsLines).length, 0);
  const verifies = opsCalls.filter(c => c.op === 'verify');
  assert.equal(verifies.length, 2);
  assert.match(verifies[0].prompt, /ops-detach\.js" start /);
  assert.match(verifies[1].prompt, /ops-detach\.js" resume /);
  assert.equal(result.pauses, 1);
});

test('a call that dies while another call already waits joins that wait and runs again, without a probe of its own', async () => {
  const state = { down: false, release: null };
  const back = new Promise(resolve => {
    state.release = resolve;
  });
  const { result, prompts, opsLines } = await timed([task('T1'), task('T2')], {
    taskAgent: async prompt => {
      const id = (prompt.match(/^TASK: (\S+)/) || [])[1];
      if (id && !/INTERRUPTED EARLIER/.test(prompt)) {
        if (id === 'T1') {
          state.down = true;
          return null;
        }
        await back; // T2 dies only after the limit has lifted again
        return null;
      }
      return id ? 'done' : { verdict: 'verified', acceptance_met: true, scope_ok: true, constraints_ok: true, findings: [], evidence: 'ok' };
    },
    opsGate: () => state.down && LIMIT_ERROR(),
    probeAgent: (_options, n) => {
      if (n >= 2) {
        state.down = false;
        state.release();
      }
      return state.down ? null : { ok: true };
    },
  });
  assert.deepEqual(statusOf(result, 'T1'), ['merged']);
  assert.deepEqual(statusOf(result, 'T2'), ['merged']);
  assert.equal(blockedWrites(opsLines).length, 0);
  assert.equal(implementerPrompts(prompts).filter(p => /^TASK: T2/.test(p)).length, 2, 'T2 ran again instead of blocking');
});

test('a lock taken over during the wait stops the run without writing', async () => {
  const state = { down: false };
  const { result, opsLines } = await timed([task('T1')], {
    taskAgent: () => {
      state.down = true;
      return null;
    },
    opsGate: () => state.down && LIMIT_ERROR(),
    probeAgent: (_options, n) => {
      if (n >= 2) state.down = false;
      return state.down ? null : { ok: true };
    },
    answers: { lock: () => ({ ok: true, held: false, holder: 'run-other' }) },
  });
  assert.equal(result.paused, true);
  assert.equal(opsLines.filter(l => /^(finish|status) /.test(l)).length, 0, 'no ledger write after the lock was lost');
  assert.match(result.stopped, /now names run-other/);
});

test('limitWaitMinutes 0 stops at once, without a timer', async () => {
  const { result } = await runEngine([task('T1')], {
    extraArgs: { limitWaitMinutes: 0 },
    taskAgent: () => null,
    probeAgent: () => null,
  });
  assert.equal(result.paused, true);
  assert.equal(result.limitWaitedMinutes, 0);
  assert.deepEqual(result.pausedTasks, ['T1']);
});

test('limit arguments are checked before any agent call', async () => {
  await assert.rejects(runEngine([task('T1')], { extraArgs: { limitWaitMinutes: 301 } }), /args\.limitWaitMinutes must be a number from 0 to 300/);
  await assert.rejects(runEngine([task('T1')], { extraArgs: { limitProbeMinutes: 0.5 } }), /args\.limitProbeMinutes must be a number from 1 to 60/);
  await assert.rejects(runEngine([task('T1')], { extraArgs: { limitWaitMinutes: '60' } }), /limitWaitMinutes/);
});

test('the dispatch guard lets the availability probe reach an implementer type', async () => {
  let probePrompt = null;
  await timed([task('T1')], {
    taskAgent: () => null,
    probeAgent: (_options, _n, prompt) => {
      probePrompt = prompt;
      return { ok: true };
    },
  });
  assert.ok(probePrompt);
  const input = JSON.stringify({ tool_name: 'Agent', tool_input: { subagent_type: 'tasks-ledger:task-implementer', prompt: probePrompt } });
  const r = spawnSync(process.execPath, [GUARD], { input, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('a limit during prepare waits and starts the run, though no lock is held yet', async () => {
  const state = { down: true };
  const { result } = await timed([task('T1')], {
    opsGate: () => state.down && LIMIT_ERROR(),
    probeAgent: (_options, n) => {
      if (n >= 3) state.down = false;
      return state.down ? null : { ok: true };
    },
    // Before prepare the real helper finds no lock of this run.
    answers: { lock: () => ({ ok: true, held: false, holder: null }) },
  });
  assert.equal(result.paused, false);
  assert.deepEqual(statusOf(result, 'T1'), ['merged']);
  assert.equal(result.limitWaitedMinutes, 30);
});

test('a limit during prepare that outlasts the wait returns a full paused result with a quoted note', async () => {
  const { result } = await timed([task('T1')], {
    extraArgs: { limitWaitMinutes: 15 },
    opsGate: LIMIT_ERROR,
    probeAgent: () => null,
  });
  assert.equal(result.paused, true);
  assert.equal(result.runId, 'test1');
  assert.equal(result.limitWaitedMinutes, 15);
  assert.match(result.stopped, /^paused before the start: agents unavailable at helper call prepare/);
  assert.match(result.pauseNote, /^"paused before the start: [A-Za-z0-9 _.,:;()/@#+=%-]+"$/);
});

test('the pause note is safe on a command line whatever the earlier failure said', async () => {
  const state = { down: false, n: 0 };
  const { result } = await timed([task('T1'), task('T2')], {
    extraArgs: { keepGoing: true, limitWaitMinutes: 15, maxParallel: 1 },
    answers: { prepare: () => ({ ok: true, start: 'abc123', integration: '/tmp/int', prs: false, maxParallel: 1, tasks: [task('T1'), task('T2')] }) },
    taskAgent: prompt => {
      if (/^TASK: T1/.test(prompt)) return 'done';
      if (/^Review task T1/.test(prompt)) return { verdict: 'needs_input', acceptance_met: false, scope_ok: true, constraints_ok: true, findings: [{ message: 'run `$(rm -rf ~)` "now"' }], evidence: 'x' };
      state.down = true;
      return null;
    },
    opsGate: () => state.down && LIMIT_ERROR(),
    probeAgent: () => (state.down ? null : { ok: true }),
  });
  assert.equal(result.paused, true);
  assert.match(result.stopped, /\$\(rm -rf ~\)/, 'the raw reason keeps the finding');
  assert.doesNotMatch(result.pauseNote.slice(1, -1), /[`$"\\]/);
});

test('a merge retry after no answer shares the detached output file of the first attempt', async () => {
  const { opsCalls, result } = await runEngine([task('T1')], {
    relay: (op, n, line) => (op === 'merge' && n <= 3 ? null : line),
  });
  assert.deepEqual(statusOf(result, 'T1'), ['merged']);
  const outs = opsCalls.filter(c => c.op === 'merge').map(c => c.prompt.match(/ops-detach\.js" (?:start|resume) "([^"]+)"/)[1]);
  assert.equal(outs.length, 4);
  assert.equal(new Set(outs).size, 1, 'one output file for both merge attempts');
});

test('a limit at the PR step ends paused and records it, instead of failing the workflow', async () => {
  const state = { down: false };
  const records = [task('T1')];
  const { result, opsLines } = await timed(records, {
    extraArgs: { limitWaitMinutes: 15 },
    answers: {
      prepare: () => ({ ok: true, start: 'abc123', integration: '/tmp/int', prs: true, tasks: records.map(({ title, ...t }) => ({ ...t, needsAcceptance: false })) }),
      prs: () => {
        state.down = true;
        return { ok: true, results: [] };
      },
    },
    relay: (op, _n, line) => (op === 'prs' ? null : line),
    opsGate: () => state.down && LIMIT_ERROR(),
    probeAgent: () => (state.down ? null : { ok: true }),
  });
  assert.equal(result.paused, true);
  assert.deepEqual(result.results.map(r => r.status), ['merged']);
  assert.match(result.stopped, /^paused: agents unavailable at helper call prs.*; resume with \/tasks-run resume; finish failed/);
  assert.equal(opsLines.filter(l => /^finish /.test(l)).length, 0, 'no agent was left to record it');
});

test('a paused run with a task set aside gives its reason once, with the resume hint', async () => {
  const records = [task('T1'), { ...task('T2'), needsAcceptance: true }];
  const { result, opsLines } = await timed(records, {
    extraArgs: { limitWaitMinutes: 15 },
    taskAgent: () => null,
    probeAgent: options => (/implementer/.test(options.agentType) ? null : { ok: true }),
  });
  assert.equal(result.stopped.match(/paused: /g).length, 1, result.stopped);
  assert.match(result.stopped, /^T2 needs acceptance; paused: .*resume with \/tasks-run resume$/);
  assert.ok(opsLines.some(l => l.startsWith('finish ') && l.includes(' paused ') && l.includes(result.stopped)), 'the ledger holds the same reason');
});
