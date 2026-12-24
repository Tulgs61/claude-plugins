---
status: done
branch: feature/tasks-ledger-faster-runs
pr: "#70"
---

# tasks-ledger 0.11.0: faster runs, same checks

## Problem

About 80 % of a task's time in live runs is waiting for commands, mostly tests, and the same tests run four
to five times per task:

1. the implementer's `proof`, often the whole check again;
2. the implementer's own run of `.claude/verify.cmd`;
3. the engine's `verify`;
4. the merge's combined check;
5. the ledger's `suite`, often the same tests once more.

Two more causes make runs long: documentation files shared between tasks chain them (one chain was 13 of 16
tasks, 6 without the documentation), and the engine runs 3 tasks at once however wide the plan is.

How often (4) repeats (3) exactly: in five local repositories with past runs, 120 of 164 task merges have the
very tree of the merged task branch (111 of 119 in the one with long chains, 9 of 45 in the others). So the
skip helps chains; for wide plans (b) and (c) do. With the dependency condition below, at most 107 of the 164 remain (99 of
119 in the one with chains). The other conditions cannot be replayed from git; in the ten task worktrees of a past run
that still exist, none holds an ignored entry its integration worktree lacks.

The verify gate hook can add one more run when an implementer stops. It stays: it is the only check of an agent
that stops outside a run, and it runs only where the user approved the command.

## a) Skip a combined check that proves nothing new

All in `plugins/tasks-ledger/scripts/tasks-git.js`.

**Record.** After a pass, `opVerify` writes `verifyPassed: { commit, command }` to the task: its commit and the exact
verify command. It writes no record, and still answers `passed`, when after the check

- HEAD is not the commit it started on, or the worktree has uncommitted or untracked files;
- a file in the index is marked `skip-worktree` or `assume-unchanged` (its change is hidden from `git status`), or
  the tree holds a submodule (`git ls-files -v -s`: a tag other than `H`, or mode 160000).

A failed check removes an older record. Both writes are best effort: when the ledger cannot be written (guard
busy, disk full), `verify` still answers what the check said, so no implementer starts because of it. A record
that could not be removed is harmless: the engine merges only after a verify that passed on the branch's tip, and a
record counts only for that tip.

The inbox drops the key (it is not in `TASK_KEYS`) and `tasks-plan` is told never to write it. This is a rule, not a
fence: whoever edits the ledger by hand can fake the record, as they can fake `status: verified` today.

**Skip.** `mergeUnderLock` runs `setup` after `merge --no-commit` as today, then takes `git write-tree`. It skips `verify` and `suite` only when all of these hold; otherwise it runs both as today:

(The rows on dependency files and ignored entries, and the two paragraphs on them, were replaced after the code
review; see "Changed after the code review".)

| Condition | Otherwise the evidence says |
|---|---|
| a well-formed `verifyPassed` exists | `no verified commit on record` |
| its `commit` is the task branch's tip | `the branch moved after verify` |
| its `command` is the verify command the merge would run | `the verify command changed` |
| `suite` is absent, or is that same command | `the suite is not part of verify` |
| the merged tree is the tree of `commit` | `the merged tree differs from the task's` |
| `setup` left tracked files unchanged (`git diff --quiet`) | `setup changed tracked files` |
| no dependency file differs between the run's start and the merged tree | `dependencies changed in this run: <file>` |
| the task's worktree exists | `the task's worktree is gone` |
| every ignored entry of the task's worktree also exists in the integration worktree | `ignored files only in the task's worktree: <up to 3>` |

A git command that fails while this is worked out counts as doubt: full check.

The last three rows go beyond the request and are needed for "without weakening". An equal tree covers only
committed files, while the two worktrees differ in what is not committed:

- *Ignored files.* The combined check also catches a task that passes only because of an ignored file it never
  committed (a generated config, a `.env`), since the integration worktree lacks it. The names come from
  `git ls-files -o -i --exclude-standard --directory`, compared without a trailing slash (`node_modules` may be a link
  in one and a folder in the other).
- *Installed packages.* `setup` runs only in the integration worktree; a task's worktree has what its implementer
  installed or linked. After a task changed a dependency, a later task can pass on the old packages. The start is
  `git merge-base <start ref> <task branch>`; dependency files are the manifests and lock files of npm, yarn, pnpm,
  bun, pip, Poetry, uv, Pipenv, Cargo, Go, Bundler and Composer, matched by name in any folder. The condition applies
  only when the ledger has a `setup`.

For the same reason `setup` still runs: `npm ci` on a lock file that was not updated keeps failing the merge.

**What the skip can still miss** (listed under Limitations in the README). Such a problem shows up at the next full
check, in a dependent task's verify, or in CI:

- contents of an ignored folder both worktrees have: a package installed by hand and never declared, packages that were
  already outdated before the run, stale build output;
- a dependency file of an ecosystem not on the list;
- a verify command that inspects git state (staged changes, a merge in progress) instead of files.

Closing the first gap needs a clean install before every verify (`git clean -fdX` plus `setup`), which deletes ignored
files and costs an install per verify. Not proposed.

**Evidence.** `checks: setup passed, verify skipped (merged tree is that of <sha>, which verify passed on)`; after a
full check, `checks: setup passed, verify passed (not skipped: <reason>), suite passed`. The `merge` answer carries
`checkSkipped: true`, and `workflows/tasks-engine.js` adds `, combined check skipped` to the task's note.

**Changed after the code review.** The review reproduced wrong skips that equal trees and a clean `git status` do not
show, so the comparison became stricter than the table above:

- Both worktrees are read from the disk after `setup`: every folder (an empty one is invisible to git), and every file
  with its bytes and executable bit (`core.fileMode=false`, line endings, clean filters, letter case). An ignored entry
  counts by name and by file or folder. Everything in the task's worktree must be in the integration worktree; evidence:
  `files differ from the task's worktree: <up to 3>`. A folder or non-ignored file only the integration worktree has counts too (`files only in the integration worktree`).
  This replaces the last row. On the worktrees of a past run
  (about 1000 files) it takes 0.13 s each.
- `verifyPassed` also holds `files`, a digest of that reading right after the check, so a file deleted between verify and
  merge is noticed (`the task's worktree changed after verify`).
- `prepare` records the run's start once as the ledger's `startCommit`. A merge base computed at the merge loses the
  changes the base branch has taken in meanwhile. Without it (older ledgers) a run with a `setup` gets the full check.
- The dependency list also covers settings, patches and the less common manifests of the same package managers.

## b) Planning rules

`skills/tasks-plan/SKILL.md`:

- `suite`: leave it out when `.claude/verify.cmd` already runs the same tests (read the command, and the script it
  calls). It is for tests the check leaves out.
- `proof`: a targeted command (the test file or test name of this task) rather than `verify.cmd`'s command or the whole
  test suite, because the implementer runs `verify.cmd` as well. The whole check only when nothing narrower shows the
  acceptance (a rename across the repository).
- `files`: as narrow as the task allows (`src/api/user.ts`, `src/api/user/**`), never `src/**` as a precaution;
  every overlap becomes a `dependsOn` edge and a longer chain. A file that turns out to be missing makes the
  implementer stop and report, so name the test files too.
- Shared documentation (README, CHANGELOG, docs index, version files) goes into one closing task that depends on
  every task it documents; the other tasks neither list these files nor ask for them in their acceptance. Exception:
  when `verify.cmd` fails without the documentation change, it stays in the task that causes it. The reply names the
  closing task and says that it waits for all the others: when one blocks, the documentation follows after
  `/tasks-run retry <Tn>`.
- `verifyPassed` is never written, and is kept as it is on tasks that are not reworked.

`skills/tasks-run/SKILL.md`: the Add step follows the same rules; an added task that must change a file an
unfinished task owns (by the overlap rule, so also the closing documentation task) depends on that task. The Approve step shows how many tasks run at once.

## c) Parallelism from the plan

`skills/tasks-plan/SKILL.md`, step 4 and the reply:

- `maxParallel`: a number the user named wins, and on a refresh an existing value stays. Otherwise, when the widest
  round has more than 3 tasks, write its size, at most 8; with 3 or fewer leave it out (the engine's default is 3).
  This replaces "Set it only when the user asks". Precondition: the check can run several times at once on one machine
  (no fixed port, no shared local database); otherwise, and when each worktree is heavy, stay at 3 or lower.
- `verifyParallel`: still written only on the user's word. When more than one task runs at once, the reply says that
  verification runs one at a time by default, so tasks finishing together wait for each other, and suggests a value
  (2, or 3 from 6 tasks at once) if the machine can take that many checks at once.
- `tasks-run` shows both numbers with the rounds before it asks for the go, and says that each of the N implementers
  also runs the full check itself, which `verifyParallel` does not limit.

The engine's default (3), its limit (16) and the `verifyParallel` default (1) stay.

## Steps

1. Tests first: `tests/tasks-git-merge-skip.test.mjs`. The verify command appends to a log outside the repository,
   so each test counts real runs.
   - Skips: a first task; a chain of two; two prerequisites combined; `suite` equal to the verify command.
   - Does not skip: no record (`status verified` without `verify`); a record from the inbox; a malformed record;
     a different tree (another task merged first); a commit after verify; a verify command changed on the base;
     another `suite`; an ignored file only in the task's worktree; `setup` that changes a tracked file; a
     `skip-worktree` file; a submodule; a failed re-verify of a commit that had passed; a dependency file changed by
     this task or by an earlier one; the task's worktree gone.
   - `verify` still answers `passed` when the ledger cannot be written, and the merge then runs the full check.
   - On a skip: `setup` still ran and a failing `setup` still aborts; evidence and answer say it was skipped; a full
     check that fails still aborts the merge.
2. `scripts/tasks-git.js`, `schemas/tasks.schema.json` (`verifyPassed`), `workflows/tasks-engine.js` (note), with their
   existing tests (`schema.test.mjs` pins the key list, a second test the number of keys).
3. Skills, with `tests/prose-plan-speed.test.mjs` for the rules in (b) and (c).
4. `README.md` of the plugin (how a run works, parallel tasks, limitations), `rules/conventions.md` (what the
   workflow re-runs).
5. Version 0.11.0 in `plugins/tasks-ledger/.claude-plugin/plugin.json` and `.claude-plugin/marketplace.json`,
   `CHANGELOG.md`.
6. `node scripts/verify.mjs`, independent code review, push, PR. No merge without the user's word.

## Does not change

The engine's `verify` and the review of every task, the implementer's own checks, the verify gate, the lock and
guard rules, the merge order, `ops-detach.js`, the engine's defaults, the `dispatch` skill. Ledgers without
`verifyPassed` (older runs) merge with the full check as before.
