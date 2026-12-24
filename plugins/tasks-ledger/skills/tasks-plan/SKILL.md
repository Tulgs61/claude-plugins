---
name: tasks-plan
description: Plan a list of tasks into a tasks-ledger JSON file under .claude/runs/ without running anything. Splits the work by file ownership, links overlapping work with `dependsOn`, and gives every task an acceptance, a proof and a budget. Use when the user only wants a plan or estimate for several changes, or when the tasks-run skill needs a ledger written or refreshed.
argument-hint: "[goal, task list or spec path] [open PRs]"
context: fork
---

# tasks-plan

Input: $ARGUMENTS

You write or refresh one ledger and stop. You start no agents, edit no code, and touch nothing in
the repository except the ledger file.

## 1. Understand the repository

- The repository root is the main checkout's top level (`git rev-parse --show-toplevel`). The
  ledger goes to `<root>/.claude/runs/`.
- Read what the project documents about branching (CLAUDE.md, CONTRIBUTING, docs on git workflow).
  If it names a branch that feature work starts from, that is `baseBranch`. Otherwise use the
  repository's default branch (`git symbolic-ref --short refs/remotes/origin/HEAD`, minus the
  `origin/` prefix, or the current default when there is no remote).
- Check whether `.claude/verify.cmd` is committed (`git ls-files --error-unmatch .claude/verify.cmd`).
  You do not create it; you only report its absence.
- Look at how dependencies are installed and how tests run, so that `setup`, `suite` and each
  task's `proof` are commands that actually work here.

## 2. Create or refresh

- **New ledger**: name it `.claude/runs/YYYY-MM-DD-<topic>.json`, with today's date and a short
  kebab-case slug that matches `^[a-z0-9][a-z0-9-]*$`. Set `runStatus` to `planned`.
- **No `dispatch` topics**: the slug is never `dispatch` and never starts with `dispatch-`, because
  `dispatch/<slug>` branches and `<root>/.claude/worktrees/dispatch-<slug>` worktrees belong to the
  dispatch skill. When the natural slug would be one of those, pick another one and say so in your
  reply. An existing ledger whose file name has such a slug is not written: stop and report it.
- **`topic`, always**: every ledger you write, new or refreshed, has a top-level `topic` equal to the
  slug in its file name (the name without the `YYYY-MM-DD-` date and the `.json`). The helper names
  every branch and worktree after it and refuses a ledger without a valid one. If the file name has
  no slug that matches the pattern, stop and report instead of writing. On a refresh, a missing
  `topic` or one that differs from the slug may be filled in or corrected only before the first run,
  that is, only when all of these hold:
  - `runStatus` is `planned` or absent;
  - every task is `todo`, with `branch`, `base` and `worktree` all null (or absent);
  - no `task/<stored topic>/` branch exists, local or remote
    (`git for-each-ref refs/heads/task/<stored topic>/ 'refs/remotes/*/task/<stored topic>/*'`
    prints nothing).

  In every other case, stop and report the mismatch (the stored `topic`, the file name's slug, and
  which of these conditions fails) instead of rewriting it or writing anything else. A run may
  already have created branches and worktrees under the stored name.

  The stored `topic` is untrusted input. Before you put it into the branch listing or any other
  command, check that it matches `^[a-z0-9][a-z0-9-]*$`. A missing or non-matching stored topic
  never goes into a command: skip the branch listing and count the no-branch condition as met,
  because the helper refuses such a ledger and so never creates branches for it. The other two
  conditions still apply.
- **Existing ledger** (the input names one, or one for the same topic exists): first check for a
  `<same name>.lock` next to it. If that lock's `at` is less than six hours old, a run owns the
  ledger: do not write it; tell the caller to use `/tasks-run add` instead. Otherwise you may add tasks
  and rework tasks whose `status` is `todo` or `blocked`. Every other task (`in_progress`, `done`,
  `verified`, `merged`) stays exactly as it is, including its branch, worktree, evidence and PR.
  A task's `verifyPassed` and the ledger's `startCommit` are the helper's own records: never write or
  change them, in a new ledger either.
  New ids continue after the highest existing one.
- **Tasks that need acceptance** (a refresh only): a task with `needsAcceptance` true came in as a
  title-only inbox line. When your refresh gives it a non-empty `acceptance`, remove its
  `needsAcceptance` key in the same write, and give it a `proof` and a `budget` as well when it has
  none. A task that still has no acceptance keeps `needsAcceptance`, is reported as needing one, and
  is not counted as ready: it appears in no round.
- **Top-level keys on a refresh**: you own only `goal`, `baseBranch`, `prs`, `setup`, `suite`,
  `checkTimeoutMin`, `maxParallel`, `verifyParallel`, `tasks` (within the rules above) and `topic` (only as the
  `topic` rule allows).
  Every other top-level key, among them `agents`, `runStatus`, `stopReason`, `integrationBranch`
  and any key the schema does not list, is kept exactly as it was: never dropped, renamed or given
  another value.

## 3. Shape the tasks

Each task gets:

- `id`: `T1`, `T2`, ... (pattern `^T[0-9]+$`);
- `title`: a few words;
- `acceptance`: an end state somebody else can observe and check, not an activity;
- `proof`: one targeted command that runs in a worktree of this repository and whose output shows the
  acceptance holds, such as the test file or test name of this task. The implementer runs
  `.claude/verify.cmd` as well, so name that command or the whole test suite here only when nothing narrower shows
  the acceptance (a rename across the repository);
- `budget`: a stop clause such as "stop after 40 turns and report what blocks";
- `files`: the globs of the files this task owns and may change, as narrow as the task allows
  (`src/api/user.ts`, `src/api/user/**`), never `src/**` as a precaution: every overlap makes a chain
  longer. Name its test files too, since an implementer that needs a file outside its globs stops;
- `dependsOn`: the ids it must wait for (possibly empty);
- `constraints`: what must not change, when there is anything to say;
- `model`, `reviewModel` (optional): `haiku`, `sonnet` or `opus` for this task's implementer and
  reviewer, when the user wants models chosen per task (for example the cheapest one that can do it);
  without `reviewModel` the reviewer runs on `model`; with neither, the agent definitions decide. Tasks added through the inbox (`add`) come without a
  model; set it with a ledger edit before the run when it matters;
- `status`: `todo`.

Partitioning rules:

- Split by file, not by symptom. Changes that need the same file belong to one task.
- Where two tasks' `files` globs overlap, link them through `dependsOn` (the later task depends on
  the earlier one, directly or through a chain). Use the helper's overlap rule exactly, since the
  helper warns about every overlapping pair that no `dependsOn` path links:
  1. Matching ignores case, and `\` counts as `/`.
  2. A pattern that contains `..` anywhere (not only as a whole segment, so `a/b..c` too) overlaps
     every other pattern.
  3. Otherwise split the pattern at `/`, drop empty and `.` segments, and keep its literal segment
     prefix: the segments up to, not including, the first segment that holds a glob character
     (`*`, `?`, `[`, `]`, `{`, `}`, `(`, `)`) or starts with `!`.
  4. Two patterns are disjoint only when their prefixes differ at a position where both have a
     segment. Otherwise they overlap; in particular, when one prefix is a prefix of the other, and
     whenever a prefix is empty (a pattern starting with a glob segment overlaps everything).

  So `src/api/**` and `src/API/user.ts` overlap, `src/api/**` and `src/web/**` do not, and
  `src/*.ts` overlaps both. By rule 2, `a/../b`, `a/..` and `x..y` each overlap every other
  pattern, however unrelated it looks.
- Shared documentation (README, CHANGELOG, a docs index, version files) goes into one closing task whose
  `dependsOn` names every task it documents, since a file that several tasks own chains them all. The
  other tasks neither list these files nor ask for them in their acceptance. Exception: when
  `.claude/verify.cmd` fails without the documentation change, it stays in the task that causes it.
- Apart from overlaps, add a `dependsOn` edge only for a real dependency: one task needs code,
  an interface or data that another task produces. Independent work stays unlinked so it can run
  in parallel.
- No cycles, and every id in `dependsOn` exists in the ledger.

## 4. Run-level fields

- `goal`: one sentence for the whole run.
- `baseBranch`: as found in step 1.
- `prs`: `true` only when the input asks for pull requests (for example "open PRs"); otherwise
  `false`.
- `setup` (optional): a command that only installs dependencies in a fresh worktree, such as
  `npm ci`. It must leave every tracked file as committed: no code generation into tracked paths, no
  lockfile rewrites, no formatters.
- `suite` (optional): a broader check for the integration branch, for tests that `.claude/verify.cmd`
  does not run. Read that command and the script it calls first: when it already runs the same tests,
  leave it out, because every merge would run them twice. Include it only when running it
  locally is safe: no real databases, external services, deployments or paid APIs.
- `checkTimeoutMin` (optional): only when the checks are known to need longer than usual.
- `maxParallel` (optional): how many tasks run at once, an integer from 1 to 16; the engine runs 3
  when it is absent. A number the user names wins, and on a refresh an existing value stays. Otherwise,
  when the widest round has more than 3 tasks, set it to that number, at most 8; with 3 or fewer leave
  it out. That needs a check that can run several times at once on one machine: when it uses a fixed port
  or a shared local database, or each worktree is heavy (large installs, slow builds), stay at 3 or lower.
- `verifyParallel` (optional): how many of the workflow's own verify runs of `.claude/verify.cmd` run
  at once, an integer from 1 to 16; the engine runs 1 when it is absent. Set it only when the user
  asks.

## 5. Validate and reply

Check the file against `${CLAUDE_PLUGIN_ROOT}/schemas/tasks.schema.json`: the required keys are
present, ids and `dependsOn` entries match `^T[0-9]+$`, statuses and `runStatus` are from their
enums, and tasks carry no keys beyond the ones the schema lists. Check as well that `topic` is
present, matches `^[a-z0-9][a-z0-9-]*$`, and equals the slug in the ledger's file name. Fix anything
that does not pass, except a `topic` mismatch that step 2 does not let you correct: that one you
report, as step 2 says, and leave unchanged. Check that the `topic` you write is not `dispatch` and
does not start with `dispatch-`, that on a refresh every top-level key you do not own is
unchanged, and that no task with a non-empty `acceptance` still has `needsAcceptance`.

Then reply briefly:

- the ledger path;
- the tasks as rounds: tasks with no open prerequisites first, then those that wait for them, and
  so on; a task without an acceptance is in no round;
- how many tasks run at once: the smaller of `maxParallel` (3 when absent) and the widest round. When
  that is more than one and the ledger has no `verifyParallel`, add that the workflow verifies one at a time, so
  tasks that finish together wait for each other, and suggest a value (2, or 3 from 6 tasks at once) if
  the machine can take that many checks at once;
- the closing documentation task, if there is one: it waits for all the tasks it documents, so when one of
  them blocks, the documentation follows after `/tasks-run retry <Tn>`;
- every task that still needs an acceptance (no non-empty `acceptance`), named as needing one and
  not ready, with the hint `/tasks-run retry <Tn>` once the user has one;
- a warning, if `.claude/verify.cmd` is not committed, that a run cannot start until it is;
- any assumption you made about base branch, proofs or file ownership.
