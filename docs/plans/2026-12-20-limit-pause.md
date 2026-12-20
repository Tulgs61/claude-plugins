---
status: in-progress
branch: feature/limit-pause
---

# tasks-ledger: clean pause at a usage limit, and pickup from it

## Problem

On a Claude subscription, a run that reaches the session (5-hour) or weekly limit falls apart:

- `agent()` returns `null` for a subagent that dies on a terminal API error, so the engine reads a
  limit as "the implementer did not finish" / "the reviewer did not finish" and **blocks** tasks that
  did nothing wrong.
- Relay (helper) calls fail the same way: `no answer from the helper after 3 attempts`, read as a failed
  verify, merge or status write. Ledger writes stop, so the ledger keeps `runStatus: running`, tasks
  `in_progress`, and a fresh `.lock` that makes `/tasks-run resume` ask whether the run is dead.
- Nothing continues the run when the limit resets.

Root cause: the engine cannot tell "agents are unavailable" from "this agent failed". Claude Code
gives hooks no limit state or reset time (`StopFailure` is main-session only and has no reset field;
`rate_limits` exists only for statusline scripts), and every ledger write needs an agent, so the
detection and the waiting have to live in the engine itself.

## Design

1. **Detect.** When a task agent returns `null` (or throws a usage-limit error), or every relay attempt
   of a helper call gets no answer, the engine sends one tiny **probe** agent with the same agent type
   and model. Probe answers: the failure was the call's own; old behaviour (block / error). Probe also
   dead: agents are unavailable, most likely a usage limit.
2. **Pause in place.** All callers share one wait. No task is blocked and nothing is written. The
   engine probes again every `limitProbeMinutes` (default 15) for up to `limitWaitMinutes` in total
   over the run (default 300 = one 5-hour window, max 300 so the run lock, refreshed at most 30 min
   before the pause, cannot go stale under the 6-hour TTL).
3. **Pick up in place.** When a probe answers, the interrupted call runs again: a helper command
   (all are safe to repeat) or the agent, whose prompt then says the worktree may hold the interrupted
   attempt's work. The run simply continues.
4. **Clean stop when the wait runs out** (a weekly limit). Running tasks are not blocked; new starts
   stop; the engine tries `finish paused "<reason>"` once (new run status `paused`, removes the lock)
   and returns `paused: true` with `pausedTasks`. If that write fails too, the ledger still resumes
   cleanly: `prepare` already resets `in_progress` to `todo`, `verified` tasks are merged on resume.
5. **Pickup across sessions.** `tasks-run` reports a paused run and resumes it with `/tasks-run resume`.
   A run whose workflow returned in this session is dead, so its run id is used for `takeover` without
   asking. When the session has a scheduling tool, the skill schedules a one-shot `/tasks-run resume`
   one hour later in this session (the next engine waits again if the limit still holds).

## Steps

- `plugins/tasks-ledger/workflows/tasks-engine.js`: args `limitWaitMinutes` (0-300, default 300) and
  `limitProbeMinutes` (>0, <=60, default 15); `AgentsUnavailable`; `probe()`, `waitForAgents()`;
  `runOps` marks an all-unanswered result; `runOpsWaiting` for every helper call (prepare, ops, sync);
  `runAgent` probes on null and re-runs after a wait; `start()` turns `AgentsUnavailable` into a paused
  task, not a block; main loop stops new starts once the wait ran out; finish with `paused`; result
  gains `paused`, `pausedTasks`, `limitWaitedMinutes`.
- `plugins/tasks-ledger/scripts/tasks-git.js`: `paused` in `RUN_STATUSES`.
- `plugins/tasks-ledger/schemas/tasks.schema.json`: `paused` in `runStatus`.
- `plugins/tasks-ledger/skills/tasks-run/SKILL.md`: args, reporting a paused run, takeover without a
  question for a run this session saw return, scheduled resume.
- `plugins/tasks-ledger/README.md`, `CHANGELOG.md`, version 0.10.0 in `plugin.json` and
  `.claude-plugin/marketplace.json`.
- Tests: `plugins/tasks-ledger/tests/tasks-engine-limit-pause.test.mjs` (wait then continue; wait runs
  out → paused, nothing blocked, `finish paused`; probe answers → old block; relay outage mid-run;
  `limitWaitMinutes: 0`; argument validation) and a helper test for `finish paused`.

## Plan review folded in (2026-12-20)

- A call counts as interrupted, without a probe deciding, when a wait began or ran between its start
  and its end (pause mark taken right before the call; a lock refresh in `finally` may wait out a pause).
- Wait default 240 min, cap 300; the lock is not refreshed while only verify runs, so after every wait
  the engine asks the new helper command `lock <runId>` and stops without writing when another run holds it.
- Only `null` or a limit-text error makes a probe "unavailable"; a hook refusal or unknown type does not.
  A test pipes the probe prompt through `dispatch-guard.js` with `task-implementer` (exit 0).
- One wait per agent kind (type + model): a waiter released by a wait for another kind probes its own kind.
- A long op repeated after a wait uses `ops-detach.js resume`, which keeps a result that finished meanwhile.
- No takeover exception: when `finish paused` could not be written, the skill runs the helper's `finish
  paused` itself (only while the lock names the result's run id), which removes the lock.
- Scheduled resume: original go covers it, at most two in a row per ledger, tool named generically.
- `limitProbeMinutes` floor 1. `worktree` answers `dirty`, and the implementer prompt mentions it.
- Delivery: branch `feature/limit-pause`, PR to `main`, reviewer, merge, CI. Check: `node scripts/verify.mjs`.
- Tests: `tests/tasks-engine-limit-pause.test.mjs`, `tests/tasks-git-limit-pause.test.mjs`; updated
  `tests/helpers/relay.mjs`, `vocabulary`, `schema`, `tasks-git-tasks` tests; `CHANGELOG.md` at the repo root.

## Not changing

- No hook, no statusline script, no reading of Claude Code's own files: none of them can see subagent
  limits, and they would only add a second source of truth.
- No change to locking, the relay check, merge logic or the review loop.
