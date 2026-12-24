---
name: tasks-run
description: Run a list of separable code changes as a tasks-ledger run - plan the ledger, show the rounds, and on the user's go start the tasks-engine workflow (an implementer per task in its own worktree, an independent reviewer, local merges, draft PRs only when asked). Also manages runs - "add <task>" joins a live run, "resume" continues a stopped one, "retry <Tn>" re-queues a blocked task, "status" shows progress, "cleanup" removes the worktrees and branches of a run whose work has landed.
argument-hint: "<task list> [open PRs] | add <task> | resume | retry <Tn> | status | cleanup"
---

# tasks-run

Input: $ARGUMENTS

## Ground rules

These hold in every mode below.

- **Nothing leaves the machine except draft PRs the user asked for.** Never merge a PR, never
  deploy, never push the integration branch, never push to or merge into a permanent branch such
  as `main` or `develop`. Task branches are pushed and draft PRs opened only by the workflow, and
  only when the ledger has `prs: true`.
- **The user decides.** No workflow start without the user's go; an explicit `/tasks-run` invocation
  for `resume` or `retry` counts as that go, and so does a resume this skill scheduled after a paused
  run (see "Paused runs"). Nothing is removed before the user agrees to the exact
  list. `takeover` is passed only after the user confirms the run holding the lock is dead, and its
  value is always the run id shown to the user, never `true`.
- **Local state stays put.** Never switch the branch of the main checkout. Never edit a ledger file
  while its run is live; a run is live while the ledger's `.lock` file exists with an `at` less than
  six hours old and the user has not confirmed that its run is dead. Right before every edit of the
  ledger itself, read the `.lock` again as under "Before a ledger edit". Reading the ledger is
  always fine.
- **No runs on a `dispatch` topic.** A ledger whose `topic` is `dispatch` or starts with
  `dispatch-` is never started, resumed or retried; see "Dispatch topics".

## Paths

- `<root>`: the main checkout's top level (`git rev-parse --show-toplevel`).
- `<ledger>`: the absolute path of a ledger in `<root>/.claude/runs/`. When the input does not name
  one, use the most recently modified `.json` there and say which.
- `<helper>`: `${CLAUDE_PLUGIN_ROOT}/scripts/tasks-git.js`, made absolute.
- `<engine>`: `${CLAUDE_PLUGIN_ROOT}/workflows/tasks-engine.js`, made absolute.

Helper calls look like `node "<helper>" <command> "<ledger>" [args]` and print one JSON line; read
`ok` and, on failure, `error`.

## Choose the mode

The first word of the input decides:

| Input | Mode |
|---|---|
| `add <task>` | Add |
| `resume` | Resume |
| `retry <Tn>` | Retry |
| `status` | Status |
| `cleanup` | Cleanup |
| anything else | New run, from a task list; "open PRs" (or similar wording) means PRs were asked for |

## New run

1. **Precondition.** Check `git -C <root> ls-files --error-unmatch .claude/verify.cmd`. If the file
   is not committed, stop and ask the user to add and commit a `.claude/verify.cmd` with a fast,
   safe check command. Nothing else starts until it exists. With a remote, the tasks start from
   `origin/<base branch>`, so it has to be pushed there too; `prepare` refuses the run otherwise.
2. **Plan.** Run the `tasks-plan` skill with the task list, and say whether PRs were asked for. It
   writes the ledger and returns its path and rounds.
3. **Approve.** Show the rounds (which tasks run together, which wait for which), the base branch,
   whether PRs will be opened, and the agent types if the user asked for their own. Show how many tasks
   run at once (`maxParallel`) and how many of the workflow's verify runs (`verifyParallel`), and say that
   each implementer also runs the full check itself, which neither number limits. Ask once for the
   go. Changes the user wants go back through `tasks-plan` before you ask again.
4. **Agent types.** If the user asked for their own agents, record them in the ledger as under
   "Agent types" before the start.
5. **Start** the workflow as described under "Starting the engine", once the ledger's `topic` has
   passed the check under "Dispatch topics".
6. **Report** as described under "Reporting".

## Add

Joins a live run without touching its ledger.

1. Turn the task into one JSON object with at least `title` and a non-empty `acceptance`. If you
   cannot state an observable acceptance from the input, ask the user for one; never write the line
   without it. Add `files`,
   `dependsOn`, `proof`, `budget` and `constraints` when you can work them out the way `tasks-plan`
   would (an implementer only starts when proof and budget are present): a targeted proof and narrow
   `files`. When it must change a file that an unfinished task owns, such as the closing documentation
   task's, name that task in `dependsOn`. Leave out `id`; the
   helper assigns one.
2. Write that object, on a single line followed by one newline, to a new scratch file with the
   Write tool (for example `<root>/.claude/runs/.add-<random>.jsonl`). The JSON never goes into a
   shell string: no `echo`, `printf`, heredoc or `node -e` carrying it.
3. Append the scratch file to the ledger's inbox, `<ledger without .json>.inbox.jsonl`, with
   `cat "<scratch>" >> "<inbox>"`, then delete the scratch file with `rm "<scratch>"`. Never rewrite
   existing inbox lines.
4. Tell the user the live run picks it up at its next check for new tasks. If no run is live, it
   is picked up when the run is resumed.

## Live lock

Resume and Retry first read the ledger's `.lock` file (`<ledger without .json>.lock`, a JSON object
with `runId` and `at` in epoch milliseconds). When it is fresh (`at` less than six hours ago):

1. Show the user the lock's run id and its age (now minus `at`, in minutes or hours).
2. Ask whether that run is dead, and stop until they answer. Offer `status` meanwhile.
3. Only on a clear yes continue, and start the engine with `"takeover": "<lock runId>"`, the run id
   you showed the user (never a bare `"takeover": true`, which would replace whatever run holds the
   lock by then). The helper call then reads `prepare <runId> takeover <heldRunId>`, so a lock that
   changed in the meantime is not replaced. On anything else, change nothing and stop.

A stale or missing lock needs no question and no `takeover`.

## Before a ledger edit

The lock can change while the user answers. Right before you edit the ledger file yourself
(recording `agents`, writing an acceptance, `proof` or `budget`), read its `.lock` again, even when
you read it a moment ago. Edit only when the lock is:

- missing;
- stale (`at` more than six hours ago); or
- still exactly the `runId` and `at` you showed the user when they confirmed that its run is dead.

Otherwise (a fresh lock you have not shown, or one whose `runId` or `at` changed since) edit nothing:
show the lock's run id and age, stop, and ask again as under "Live lock".

## Dispatch topics

New run, Resume and Retry first read the ledger's `topic`. If it is `dispatch` or starts with
`dispatch-`, refuse: start, resume and retry nothing, and tell the user

- **why**: `dispatch/<slug>` branches and `<root>/.claude/worktrees/dispatch-<slug>` worktrees
  belong to the dispatch skill, and a run under such a topic would put its `task/<topic>/…`
  branches and `<topic>-…` worktrees among them;
- **how to rename it**: pick a new slug that matches `^[a-z0-9][a-z0-9-]*$` and is neither
  `dispatch` nor starts with `dispatch-`, rename the ledger to `YYYY-MM-DD-<new slug>.json` (and its
  `.inbox.jsonl`, if there is one, to match), then run `tasks-plan` on it, which sets `topic` to the
  new slug. `tasks-plan` corrects a `topic` only before the first run; once the run has created
  branches or worktrees under the old topic, clean those up first or plan the remaining tasks into a
  new ledger.

You rename nothing yourself.

## Agent types

When the user asks for non-default agent types, record them in the ledger's top-level `agents`
object: `implementer` for the implementer's agent type, `reviewer` for the reviewer's, `relay` for the
agent that runs the helper commands (`default` = the plain workflow subagent), each only when asked for (letters, digits, `_`, `-` and `:` only, at most 64 characters). Write the ledger with the
Edit tool only before the run starts, never while a run is live, and only after reading the `.lock`
again as under "Before a ledger edit"; the engine reads the object from
the ledger on every start, so a resume needs nothing more. Passing `implementerAgent` or
`reviewerAgent` as engine arguments still overrides the ledger; do that only when the user wants a
different agent for this one start. A task's own `model` and `reviewModel` override the model of
whichever implementer and reviewer type runs it, custom types included; without `reviewModel` the
reviewer runs on the task's `model`. A rejected review gets up to two fix rounds by the implementer
before the task blocks, so a task blocked by its review already failed three reviews (or asked for input).

## Resume

1. Read the ledger, refuse a `dispatch` topic as under "Dispatch topics", and handle a fresh lock
   as under "Live lock".
2. If the user asked for other agent types this time, record them as under "Agent types" (the run
   is not live now: its lock is stale, missing, or confirmed dead).
3. Start the workflow as under "Starting the engine" with a new run id, adding `takeover` with the
   shown run id only when the user confirmed under "Live lock" that the other run is dead. Agent
   types already in the ledger's `agents` object need no engine arguments.
4. Report.

## Retry

1. Read the ledger and refuse a `dispatch` topic as under "Dispatch topics". Retry admits two
   cases: a `blocked` task, and a `todo` task with `needsAcceptance` true. Any other task (or an
   unknown id) is refused: say why and stop.
2. Handle a fresh lock as under "Live lock". Nothing below happens until the user has confirmed
   that the locked run is dead.
3. **Needs acceptance.** If the task has `needsAcceptance` true (a title-only line someone
   appended to the inbox), refuse the retry until the user supplies an observable acceptance. Such a
   task usually lacks `proof` and `budget` as well, and without them it is blocked again: ask for
   the missing `proof` and `budget` together with the acceptance, or work them out with the user the
   way `tasks-plan` would. Then, with no run live and after reading the `.lock` again as under
   "Before a ledger edit", write the acceptance to the task's `acceptance` and any missing `proof`
   and `budget` in the ledger with the Edit tool, and remove its `needsAcceptance` key in the same
   edit.
4. Only if the task is `blocked`, put it back in the queue through the helper:
   `node "<helper>" status "<ledger>" <Tn> todo "retry requested by the user"`. A `todo` task is
   already queued and gets no `status` call.
5. Continue as in Resume from step 2, with `takeover` set to the run id shown in step 2 if the user
   confirmed there that its run is dead.

## Status

Read the ledger and show, per task, its id, title, status, branch and PR, then the run's
`runStatus` (`paused`: stopped by a usage limit, ready for `/tasks-run resume`),
`stopReason`, and whether a lock makes the run live. List every task with
`needsAcceptance` true as needing acceptance, with the hint `/tasks-run retry <Tn>` once the user has one.
Change nothing.

## Starting the engine

Start the Workflow with the script at `<engine>`. If this session may not read files in the
plugin directory, start it by its name `tasks-ledger:tasks-engine` instead. Its args:

```json
{
  "ledger": "<ledger, absolute>",
  "script": "<helper, absolute>",
  "runId": "<fresh id>"
}
```

- Never start on a ledger whose `topic` is `dispatch` or starts with `dispatch-` (see "Dispatch
  topics").
- `takeover` is added only after the user confirmed that the locked run is dead, and its value is
  that run id as a string, for example `"takeover": "run-20261004-120000-ab12"`; never `true`.
- `runId` is new for every start and matches `^[A-Za-z0-9-]{4,64}$`, for example
  `run-20261004-153012-k3x9`.
- Add `"keepGoing": true` when the user wants the run to continue past a blocked task (tasks that do
  not depend on it keep starting). Without it the first failure stops new starts. It suits failures of
  one task; when every task fails the same way (verify.cmd, the helper), fix that before resuming.
- Agent types the user asked for are in the ledger's `agents` object (see "Agent types"). Add
  `implementerAgent` and/or `reviewerAgent` only when the user wants an override for this one start;
  they win over the ledger.
- Usage limits need no argument: when agents stop answering (a subscription's session or weekly
  limit), the engine pauses in place, checks every 15 minutes whether agents answer again and then
  continues the interrupted step, for up to 240 minutes over the run. Add `"limitWaitMinutes": <0-300>`
  only when the user wants a different wait (0 stops at once), and `"limitProbeMinutes": <1-60>` for
  a different check interval. See "Paused runs" for what happens when the wait runs out.
- If the result has `locked: true`, another run holds the ledger. Show its error, which names the
  lock's run id and age, and ask the user whether that run is dead. Only on a clear yes start again
  with `takeover` set to that run id, so the helper runs `prepare <runId> takeover <heldRunId>`.
  If the lock names another run by then, the start is refused again: show the new run id and ask
  anew.

## Reporting

When the workflow returns with `paused: true`, follow "Paused runs" first. Otherwise, or after that,
read the ledger once more and tell the user:

- **Stopped because**: the result's `stopped`, or that the run completed.
- **Next step**: for example `/tasks-run retry <Tn>` after fixing what blocked a task, `/tasks-run resume`
  for waiting tasks, reviewing the draft PRs, or taking over the integration branch
  `task/<topic>/integration` (from the result's `integration` worktree) into the project's own flow.
- **Per task**: id, status, branch and PR (or "none").
- **Warnings**: every entry of the result's `warnings`, such as a failed `git fetch` (the run then started
  from older refs) or tasks with overlapping `files`. When it is empty, say nothing about warnings.
- **Needs acceptance**: every task with `needsAcceptance` true, marked as needing an acceptance
  before `/tasks-run retry <Tn>` can run it.
- **Cleanup**: when the result's `cleanup` is set (a finished run), pass on its hint: `/tasks-run cleanup`
  once the PRs merge, or once the integration branch is merged. When it is `null`, say nothing about
  cleanup.

## Paused runs

A result with `paused: true` means agents stayed unavailable (most likely a usage limit) longer than
the engine waited. The pause itself blocked nothing: the tasks it was driving are listed in the result's
pausedTasks and keep their ledger status, which the next `prepare` turns from `in_progress` back into
`todo` (a `verified` task is merged then). Uncommitted work they left in their worktrees is handed to
the next implementer.

1. **Record the pause, if the engine could not.** No agent may have been left to write the ledger.
   Read the ledger's `.lock`: only while it still names the result's `runId`, run
   `node "<helper>" finish "<ledger>" paused <pause note> <runId>`, where `<pause note>` is the
   result's pauseNote field copied exactly as it is (the engine already quoted it for the command
   line; never put the result's `stopped` text there yourself). The helper removes the lock when it
   names that run id, so the resume below needs no question. Without a lock, run nothing. When the
   `.lock` names another run (the result then has `locked: true`), run nothing and handle it as under
   "Live lock" before anything else in this section.
2. **Report**: that the run paused because agents were unavailable, how long the engine waited (the
   result's limitWaitedMinutes), the paused tasks, and that the pause blocked
   none of them. Tasks in the result's `blocked` failed before it: name them with
   `/tasks-run retry <Tn>`.
3. **Pick up.** When the run paused before any task started and the ledger has a `setup`, that
   command may still be running in the integration worktree: resume only once it has ended. Resume with
   `/tasks-run resume` once the limit has reset; the resumed run continues from the ledger as it is,
   and waits again if the limit still holds. If this session has a tool that schedules a message back
   into this same session (a one-shot scheduled task or a wakeup), schedule `/tasks-run resume
   <ledger>` for 60 minutes later and say so; the user's go for the run covers it. Schedule at most two
   such resumes in a row for one ledger: after the second paused result, schedule nothing and tell the
   user to run `/tasks-run resume` once their limit has reset. Without such a tool, tell the user that
   command.

The session that reports this shares the subscription's limit, so this report may only come with the
session's next turn. Nothing is lost meanwhile: the ledger resumes as it is.

## Cleanup

`/tasks-run cleanup` removes what a run left behind once its work has landed (its PRs merged, or the
integration branch merged into the base branch). The helper decides what is safe to remove; you show
its answer and ask.

0. **Check the lock.** The helper takes the ledger's `.lock` for the whole call and refuses while a
   run holds it (`locked: true`). Then remove nothing: show its error, which names the lock's run id
   and age, and stop. A lock left by a crashed run blocks cleanup for up to six hours; the way out is
   `/tasks-run resume` once the user confirms that run is dead (see "Live lock"), and the end of that
   run. Cleanup never takes over a lock.
1. **Collect.** Run `node "<helper>" cleanup "<ledger>" dry-run`. It changes nothing and answers
   with `removable` items (`branch`, `worktree`) and `kept` items with a `reason`. Its items are the
   local branches `task/<topic>/<Tn>`, `task/<topic>/<Tn>-base` and `task/<topic>/integration`, each
   with the worktree that has it checked out: the helper reads `git worktree list --porcelain` and
   matches a worktree on its branch, never by its directory name alone. A `dispatch-<slug>` worktree
   on a `dispatch/<slug>` branch is never a cleanup item, and neither is the main checkout.
2. **Leave a taken-over integration branch alone.** When the user took over the integration branch
   `task/<topic>/integration` into the project's own flow, it and its worktree
   `<root>/.claude/worktrees/<topic>-integration` are not cleanup items. If the dry run lists it as
   removable while the user still needs it, run no cleanup and say why. Ask when you cannot tell.
3. **List and ask.** Show every removable item, then every kept item with its reason (`dirty`,
   `outside`, `pr open`, `needed by <Tn>`, `unconfirmed: …`). Remove nothing before the user agrees to that list.
4. **Remove.** Run `node "<helper>" cleanup "<ledger>"` and report its `removed` and `kept` lists.
   The helper removes only what it confirmed merged: a task branch whose tip is in the base branch,
   or whose recorded PR is merged at exactly that tip (a squash merge); a `-base` branch inside a
   confirmed task branch; the integration branch when it is in the base branch or holds nothing but
   confirmed task work. It runs `git worktree remove` without `--force`, so a worktree with a tracked
   or untracked change stays (ignored files such as a local `.env` are removed with it), and
   `git branch -D` only for a branch whose merge it confirmed. Anything that changed since
   the dry run is judged again and may be kept.

Remote branches and PRs are left alone.
