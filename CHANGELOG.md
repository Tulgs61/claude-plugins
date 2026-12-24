# Changelog

All notable changes to the plugins in this marketplace are documented in this file, one section per
plugin. Each plugin is versioned on its own.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and every plugin
follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html). A release of plugin `<name>` at
version `<version>` is tagged `<name>--v<version>`.

## session-handover

### [0.3.4] - 2026-12-24

#### Fixed

- `/handover` reads a code block under a second- or third-level entry of `TOPICS.md` (indented by 4 spaces
  or more) as part of that entry, as the topics panel does. Before, its content was read as part of the
  list (#67).
- A very long line of backticks in `TOPICS.md` or `HANDOVER.md` no longer stalls `/handover`.

### [0.3.3] - 2026-12-24

#### Fixed

- After `/fresh` and `/clear`, a code block that opens on a list line (such as a numbered step that starts
  with a fence) no longer hides the headings after it. Before, its closing fence was read as an opening
  one, so the next action could be missing from the injected handover.
- After compaction or resume, a plan whose `status: done` carries a YAML comment (`done  # merged in #45`)
  is no longer named as the active plan.
- `/handover` reads a code block nested under a topic in `TOPICS.md` as part of that topic, also when its
  lines are not indented, and a line of inline code in three backticks as text, as the topics panel does.

### [0.3.2] - 2026-12-15

#### Fixed

- After `/fresh` and `/clear`, a `HANDOVER.md` that cannot be read no longer ends in silence: the
  session is told the handover was not loaded and to run `/pickup`.
- The `## Topics` facts stop asking GitLab after 30 seconds per run and say how many links were left
  out. A missing `gh` or `glab` and a timeout are now told apart.

#### Changed

- `/fresh` checks that the marker belongs to the handover it just wrote inside the script
  (`fresh-marker.js --handover <file>`, by file identity), instead of having Claude compose a
  quoted `test -ef` command. A different file arms nothing and exits 3.

### [0.3.1] - 2026-12-09

#### Changed

- Shows as "Session Handover", with a shorter description and a README laid out like the other
  READMEs here (install, requirements, examples, configuration, files it writes, limitations).
  No behaviour changes.

### [0.3.0] - 2026-12-09

#### Changed

- The plugin is renamed from `handover` to `session-handover`; install it as
  `session-handover@tulgs61-plugins`. The skills keep their names and are invoked as
  `/session-handover:handover`, `/session-handover:pickup` and `/session-handover:fresh`; the hook's
  `/pickup` hint names the new prefix. The marketplace lists the old name under `renames`, so updating
  it moves the enabled state and the `forgeHosts` setting to the new id. If the plugin is missing after
  the update, run `claude plugin install session-handover@tulgs61-plugins`; the settings are kept.
  `HANDOVER.md`, `TOPICS.md` and the `/fresh` marker are read and written as before.

### [0.2.0] - 2026-12-09

#### Added

- `/handover` links the repository's topics list (`TOPICS.md`, kept by the topics plugin or by hand) in
  an optional `## Topics` section, with its open and done counts and the state of every issue and PR
  its entries link (`open`, `closed`, `merged`, `not planned`, `not found`).
- `/handover` offers open topics without an issue as `follow-up` issues. Only the ones the user accepts
  are created, and their numbers are added to the entries. `/fresh` writes the section but skips the
  offer.
- `/pickup` compares those link states with the ones the handover recorded and reports each change,
  new link and dropped link as drift.
- `scripts/topics-links.js` reads the list and asks `gh` or `glab` for the states, with read calls
  only. It reads `TOPICS.md` and `HANDOVER.md` only as regular files of at most 1 MiB, never through a
  symbolic link, and lists at most 100 links per line.
- The `forgeHosts` setting (Extra forge hosts) names self-hosted GitHub Enterprise or GitLab hosts the
  script may ask; `github.com` and `gitlab.com` are always allowed.

### [0.1.2] - 2026-10-06

#### Changed

- The check that a `/fresh` marker owned by another user is neither honoured nor deleted is now tested on
  every platform without root, by running the hook with a stubbed `process.getuid`. A control test with
  the owner's uid shows the same setup resumes, so the foreign-owner result comes from the owner check.

### [0.1.1] - 2026-10-05

#### Fixed

- `/fresh` arms exactly one marker, under the repository root with symlinks resolved and in the file
  system's canonical spelling (on macOS this also fixes letter case). A `/clear` through a symlinked or
  differently cased path now resumes, and a marker can never be used twice, whatever the order of
  arming and clearing.
- The marker holds only `createdAt`. The hook no longer reads a list of root spellings from it and
  works out both candidate paths itself. A marker with more than one hard link is not trusted.
- The handover injected after `/fresh` is never cut inside a fenced code block or in the middle of a
  surrogate pair. The cut uses the same fence rules as heading detection.

#### Changed

- Tests that could not fail now pin real behaviour: which guard handles a closed or broken stdout,
  fence edge cases, the finished-plan modification-time case and a marker owned by another user.

### [0.1.0] - 2026-10-05

#### Added

- `/handover [focus]` writes or refreshes one `HANDOVER.md` in the repository root, merged in place, with
  branch, SHA, PR and CI state from real commands, linked follow-up issues and one next action.
- `/pickup` reads `HANDOVER.md` and what it points at, checks the recorded state against `git` and the
  forge, reports drift and then carries out the next action.
- `/fresh <next prompt>` writes a lean handover, arms a one-shot marker and carries the next prompt across
  `/clear`.
- SessionStart hook (`startup`, `resume`, `clear`, `compact`): re-injects the handover after `/fresh`,
  asks Claude to re-read the active plan and task ledger after compaction or resume, and hints at pickup
  when a `HANDOVER.md` exists. Node built-ins only, fail-open.
- The `/fresh` marker is honoured only when it is a regular file owned by the current user and not group-
  or world-writable.
- Shared repository conventions in `rules/conventions.md`.

## tasks-ledger

### [0.11.0] - 2026-12-24

#### Added

- A merge skips `verify.cmd` and `suite` when they would only repeat the `verify` the helper itself ran in the
  task's worktree: the same command on the same files. This is common in chains of dependent tasks. `setup`
  still runs. The full check runs in any doubt: no record of the helper's own verify, a branch that moved,
  another merged tree, a changed verify command, a `suite` that verify does not cover, a dependency file
  changed in the run, or any file or folder on disk that differs from the task's worktree. Ignored files are
  compared by name, not by content. The task's evidence says that the check was skipped, or why not. The
  README lists what a skipped check can miss.
- The ledger's tasks have `verifyPassed`, the helper's record of the commit, command and files its verify passed
  on, and the ledger has `startCommit`, the commit the run started from.

#### Changed

- `tasks-plan` plans for shorter runs: no `suite` when `verify.cmd` already runs the same tests, targeted
  proofs instead of the whole check, `files` as narrow as possible, and shared documentation in one closing task.
- `tasks-plan` sets `maxParallel` to the plan's widest round, at most 8, when that is more than 3 and the check
  can run several times at once. A number you name wins. It also points out `verifyParallel`, since verification
  runs one at a time by default, and `/tasks-run` shows both before it asks for the go.

### [0.10.1] - 2026-12-24

#### Fixed

- A usage limit while the PRs are opened ends the run as paused. Before, the workflow failed, the ledger
  stayed `running` and its lock stayed behind.
- The ledger's `setup` may take longer than 10 minutes: `prepare` now runs detached, like `verify` and
  `merge`. Before, the Bash tool cut it off three times and the run never started. A `prepare` whose run
  ended meanwhile changes nothing, and a second one of the same run is refused while the first works.
- `prepare` refuses a `.claude/verify.cmd` that is committed locally but missing on the ref the tasks
  start from (`origin/<base>`), and says to push it. Before, each task cost two implementer attempts and
  then blocked.
- A `verify` whose answer is lost on the way is asked for once more and then blocks the task; it no longer
  counts as failed work and starts an implementer.
- A merge that landed but whose answer was lost stays `merged`, and the tasks that depend on it start.
- `/tasks-run cleanup` keeps a branch that an unfinished task still starts from (`needed by <Tn>`).
- Warnings of the helper, such as a failed `git fetch` or overlapping `files`, reach the log and the
  result's new `warnings` field. They were dropped before.
- A paused run gives its reason once, with the resume hint intact, and the report names tasks that had
  blocked before the pause.
- Only the first implementer is told about uncommitted work an interrupted attempt left behind.
- The verify gate keeps an edit another agent makes while the check runs, so the next stop checks it. It
  was forgotten before, and a broken tree could pass.
- A check that ends but leaves a process in the background counts by its exit status after 2 seconds, and
  the leftover process is ended. Before, the stop hung for 3 minutes and counted as failed.
- The gate finds the check when the working directory is a symbolic link into the repository, and when
  an edited path is spelled in another letter case on a case-insensitive file system (not on Windows).
- `verify-consent.js revoke` on a submodule removes the approvals of every check directory in it.
- A dispatch blocked for a missing `PROOF` or `BUDGET` says which form the label needs.

### [0.10.0] - 2026-12-20

#### Added

- Usage limits pause a run instead of breaking it. When an agent call gets no answer and an
  availability probe of the same agent type and model gets none either, the engine pauses in place,
  blocks nothing, probes every `limitProbeMinutes` (default 15) for up to `limitWaitMinutes` over the
  run (default 240, at most 300) and repeats the interrupted step once agents answer again.
- A run whose wait runs out ends with `runStatus: paused` (`finish paused`, which frees its lock) and
  `paused: true` in the result; `/tasks-run resume` continues it cleanly, and `tasks-run` records the
  pause itself when no agent was left to, and schedules that resume where the session can.
- Helper `lock <runId>`: whether the run lock still names the run (refreshed when it does). The
  engine checks it after a wait and stops without writing when another run took the lock.
- `worktree` answers `dirty`; the implementer is told about uncommitted work an interrupted attempt
  left behind. `ops-detach.js resume` keeps a verify or merge result that finished during a pause.

### [0.9.1] - 2026-12-15

#### Fixed

- Creating a run's worktrees no longer runs `git worktree prune`, which also dropped the registration of
  every other worktree whose folder could not be seen at that moment, such as one on an unmounted
  volume (#33). Only the one stale registration that would block the new worktree is removed: one whose
  folder is gone and that is registered at the same path or holds the same branch.
- `prepare` gives up a `git fetch origin` that still hangs after 60 seconds and warns, as on a failed
  fetch, instead of waiting indefinitely.
- Two `verify` or `merge` starts at the same moment no longer both run the command: the heartbeat is
  created exclusively. A stale heartbeat is taken over; a fresh one is never removed.
- On Windows, bash for `.claude/verify.cmd`, `setup` and the ledger's checks is no longer the WSL
  launcher in `System32`. Git for Windows' bash is used, also when only Git's `cmd` folder is on `PATH`.
  The helper now finds bash the way the verify gate does, by absolute path and never from the
  repository.
- The verify gate removes its own state files that were not written for 7 days, so the temp directory no
  longer collects one file per session and project.

### [0.9.0] - 2026-12-15

#### Added

- A `tasks-ledger:relay` agent with only the Bash tool runs the helper commands of a run. It starts
  with about 9k tokens of context instead of about 40k for the plain workflow subagent, which every
  helper call (several per task) used before. The ledger's `agents.relay` or the workflow arg
  `relayAgent` picks another type; `default` selects the plain subagent.
- `verifyParallel` in the ledger: how many of the workflow's own verify runs of `.claude/verify.cmd`
  run at once. It defaults to 1, so parallel tasks no longer each start the project's whole check at
  the same time. A merge's combined check and the implementers' own runs are not counted.

#### Changed

- The third and last attempt of a helper call runs on `sonnet` instead of the session model.
- A session that does not know the relay agent (an older install) falls back to the plain workflow
  subagent for the rest of the run and logs it, without using up an attempt.

### [0.8.1] - 2026-12-09

#### Changed

- A shorter description, and a README laid out like the other READMEs here (install, requirements,
  examples, configuration, files it writes, limitations). No behaviour changes.

### [0.8.0] - 2026-12-09

#### Changed

- The `tasks` skill is renamed to `tasks-run`: invoke it as `/tasks-run` or `/tasks-ledger:tasks-run`,
  with the same sub-commands (`add <task>`, `resume`, `retry <Tn>`, `status`, `cleanup`). Claude Code
  has a built-in `/tasks` command, so the old bare name only reached this skill where a personal skill
  shadowed the built-in; `tasks-run` sits beside `tasks-plan` and works for everyone. The old name is
  removed with no forwarding skill, and the hints a run prints (such as the `cleanup` reminder) name
  `/tasks-run`. Ledgers, the `tasks-engine` workflow and the helper are unchanged.

### [0.7.1] - 2026-11-11

#### Fixed

- `removeWorktreeAfterMerge` removed any worktree on the task branch, including one made by hand outside
  `.claude/worktrees/`, together with its ignored files (a local `.env`). It now removes only worktrees
  inside `<root>/.claude/worktrees` (the rule `cleanup` already used) and keeps the others with the reason
  `outside .claude/worktrees`.

### [0.7.0] - 2026-11-03

#### Added

- Engine argument `keepGoing` (default `false`). With `true`, a blocked task no longer stops the run:
  tasks that do not depend on it keep starting, its dependents stay `todo`, and the run ends as
  `stopped` with every blocked task in `blocked`. Without it, the first failure still stops new starts.

- `scripts/ops-detach.js` runs `verify` and `merge` detached and lets the ops agent wait for them in
  slices of at most 9 minutes. A repository check that takes longer than the Bash tool's 10-minute
  foreground limit no longer gets killed half-way through a merge. The runner keeps a heartbeat file
  fresh. A second `start` while that heartbeat is fresh starts nothing, so a retried ops agent never
  runs a merge twice at once. `wait` answers `NOT RUNNING` when there is neither a result nor a fresh
  heartbeat (the runner died, or `start` never ran), which counts as a failed attempt instead of an
  endless wait. It deletes a result once it has printed it, so no result is handed to a later call.
- `merge` holds a lock in the integration worktree's git directory for its whole duration. A second
  merge while the holder is alive fails with `another merge is running` (`locked: true`) and touches
  nothing. A lock whose process is gone, or that is older than six hours, is taken over.
- `worktree` also answers `commits` (beyond the base), `head` and `reviewedHead`. A restarted task
  whose branch already has commits that no review has judged is verified first. When that passes,
  the task goes straight to review and no implementer runs. When it fails, the implementer starts with
  that failure as its previous attempt.
- `status <id> blocked <evidence> reviewed` records the branch head a blocking review judged
  (`reviewedHead`, new optional ledger field), and so does a `review inconsistent` block. A restart of
  that unchanged head goes to the implementer again, never straight back to review. A task a review
  blocked before this version has no `reviewedHead`: on restart it is verified and reviewed once more
  without an implementer. The review gate still applies, so this costs a cycle but lets nothing through.
- Optional task fields `model` and `reviewModel` (`haiku`, `sonnet` or `opus`) pick the model of that
  task's implementer and reviewer, so a run can give small tasks a cheaper model. Unset, the agent
  definition's model applies as before. `task` hands both through; a ledger naming another value is
  refused when it is read. Without a `reviewModel` the reviewer runs on the task's `model`, so a cheap
  implementer's work is not judged by a more expensive model by default.
- Review fix rounds: a rejected review (or a `verified` one with a high finding) sends the task back to
  its implementer with the findings, in the same worktree, up to two times; each round is verified and
  reviewed again, and the next rejection blocks the task. `needs_input` still blocks at once.
- Ledger option `removeWorktreeAfterMerge` (boolean, default `false`). With `true`, a task's worktree is
  removed after the task merges (its build output can be gigabytes); the task branch stays, so
  dependants still start from it. The `merge` answer carries `worktreeRemoved` (the path) or
  `worktreeKept` (the reason). A worktree with tracked or untracked changes, whose status cannot be
  read, or that git refuses to remove is kept and the merge still succeeds. Ignored files, including
  ones ignored by global excludes such as `.env`, go with the worktree without a warning, and the
  removal never uses `--force`. When git's removal fails half way (a file held open), the answer also
  carries `worktreeLeftover`: the folder is left but is no longer a worktree.

#### Changed

- Ops agents run on `haiku` at low effort. Only the third and last attempt of a call inherits the
  session model, in case the small model keeps altering the copy.
- A merge that failed for a passing reason (no answer from the helper, for example) is run once more.
  A conflict, a failed combined check, untracked files in the way, a merge lock held by another live
  merge, or an answer the relay keeps altering is not retried.
- Under its lock, `merge` first undoes a merge an earlier, killed call left half done (`MERGE_HEAD`
  present) with `git merge --abort`. Other uncommitted changes to tracked files survive the abort and
  are still refused.
- Worktree paths that the helper reports as Windows drive paths with backslashes (`C:\…`) are
  converted to forward slashes. A backslash anywhere else still makes the path unsafe.
- Cheaper lock refreshes. The engine passes the ids it already knows (`sync <ledger> <runId> known
  T1,T2,…`), and the helper leaves those tasks out of its answer, so a heartbeat no longer relays the
  whole ledger. Tasks added through the inbox are still listed in full. The refresh interval goes from
  10 to 30 minutes (the lock goes stale after six hours). In a 23-task run, `sync` relays were about
  half of the helper agents' cost.

### [0.6.0] - 2026-10-24

#### Added

- `/tasks cleanup` and the helper command `cleanup <ledger> [dry-run]` remove the worktrees and
  local `task/<topic>/…` branches of a run whose work has landed. A task branch goes only when its tip
  is in the base branch, or its recorded PR is merged at exactly that tip (squash merges). A `-base`
  branch goes with its confirmed task; the integration branch goes when it is in the base branch or
  holds nothing but confirmed task work, also over several cleanup passes. Dirty worktrees,
  worktrees outside `.claude/worktrees/` (also while their directory is missing) and unconfirmed
  branches are kept with a reason. Cleanup holds the run lock, is refused while a run is
  live, removes worktrees without `--force`, never writes the ledger and never touches remote
  branches or PRs. The skill shows a dry run and asks before anything is removed. (#31)
- The optional ledger field `maxParallel` (1 to 16) caps how many tasks run at once. `prepare`
  reports it, and every command refuses a ledger with another value. (#31)
- A finished run returns `cleanup`, a reminder to run `/tasks cleanup` once its PRs merge or its
  integration branch is merged. (#31)

#### Changed

- The workflow runs at most 3 tasks at once when the ledger sets no `maxParallel`. Before, it started
  every ready task at the same time. (#31)
- The "Cleanup" steps of the tasks skill run the helper instead of git and forge commands the model
  typed itself. (#31)

### [0.5.1] - 2026-10-24

#### Added

- `approve` records an approval on native Windows. It asks in the console window it runs in (it
  writes to `CONOUT$`, reads the answer from `CONIN$` and closes both on every path); without a console
  it exits 2 at once and never waits. The gate offers a PowerShell command there: `$env:` assignments,
  then `node`, every value in single quotes with every single-quote character doubled (also the
  typographic ones such as `‘` and `’`). CI runs the test for it on `windows-latest`. (#8)

#### Fixed

- The verify gate asks for approval once per check directory in each session, not once per project. A
  stop in an unapproved subdirectory now shows that directory's request even after the top level was
  asked about. Session state written by older versions is still read. (#12)
- On POSIX a backslash in a stored check directory is part of the name, not a separator: a real
  directory named `a\..\b` can be approved and its approval is honoured. A stored `a/../b` or `../x` is
  still ignored, and on Windows both separators still count. (#13)
- A line another writer appended to the inbox while a carry-over write failed partway is no longer
  lost. When it is joined to the incomplete line left behind, the next `sync` reads it from the line's
  ending and drops the incomplete part. (#15)
- The workflow scans a relayed answer upward for the last line whose check holds, so a line the relay
  appended after the sealed answer no longer costs an attempt. (#19)
- The `T<n> started` log line names the task's title again. A task resumed as verified logs that it is
  being merged. (#19)
- A proof or budget given as a non-string value, such as a number, counts as present again when
  `needsAcceptance` is computed, as it did before 0.5.0. (#21)

#### Changed

- On Windows the consent store's location must be fully qualified: a drive letter followed by `\` or
  `/`, or a UNC path. `\x`, `/x` and `C:x` leave the store unavailable. (#8)
- The task listing no longer carries `resumeVerified`; nothing wrote or read it. (#19, #21)
- The `tasks-git` and `tasks-engine` specs describe the 0.5.0 relay check, the `task <ledger> <id>`
  command and the full record fetched before dispatch. The engine spec says a lock refresh (`sync`)
  counts as in progress only once its helper call is made, so two tasks starting together behind queued
  helper calls may each send one `sync` for the same boundary. The timer test now checks that no `sync`
  is sent while only verify runs. (#11, #20)

### [0.5.0] - 2026-10-17

#### Fixed

- The workflow no longer acts on helper answers that the relaying agent abridged or changed. On a large
  ledger, a relay returned a shortened but still valid `prepare` answer whose tasks had lost their
  acceptance, proof and budget, and the workflow blocked every task as not dispatchable. Every line
  `tasks-git.js` prints now ends with a check over its payload (`len`, `sum`: the length and the FNV-1a
  32-bit hash of the payload's JSON text). The workflow recomputes it on every relayed answer. A missing
  or mismatching check counts as a failed attempt and the command is run again, up to 3 times. After
  that the call fails with `helper answer was altered in transit`.
- `merge` run again for a task it already merged answers as the merge did and changes nothing. Before,
  a retried `merge` failed because the task was no longer `verified`.

#### Changed

- `prepare`, `sync` and `finish` list only each task's scheduling fields (`id`, `status`, `dependsOn`,
  `files`, `branch`, `base`, `worktree`, `pr`, `needsAcceptance`, and `resumeVerified` when the ledger
  has it), which keeps answers short. A task without an acceptance that lacks a proof or a budget is
  listed with `needsAcceptance: true`.
- The workflow tells the ops agent to copy the helper's answer verbatim however long it is, and names
  the check it will verify.

#### Added

- Helper command `task <ledger> <id>` returns one task's full dispatch record (title, acceptance, proof,
  budget, constraints, files and the scheduling fields). The workflow fetches it right before
  dispatching a task and builds the implementer and reviewer prompts from it. The proof, budget and
  acceptance checks use that record.

### [0.4.1] - 2026-10-06

#### Security

- Atomic writes of the ledger and the run lock create their temporary file exclusively and never follow a
  symbolic link at that name. The name now carries a random part. When something already exists there,
  the write fails, nothing outside the runs directory is written, and the target is unchanged.
- Lines appended to the inbox while `sync` was reading it are carried over only into a new inbox or into
  an existing regular file with a single link. Before, they were appended through whatever was at the
  inbox path, including a symbolic link or a FIFO. In every other case the lines stay in the moved-aside
  inbox, and the answer warns and names that file.

#### Fixed

- A carry-over that cannot be written no longer fails `sync` or `prepare`, and no longer makes `prepare`
  roll back the run lock after the ledger was written: the answer stays successful and warns.
- A carry-over write that fails partway is undone. When another writer appended to the inbox in the
  meantime, or the truncation itself fails, the inbox is left as it is and the warning says it may hold
  part of the lines; when another writer's lines may have been joined to them, it also names the inbox
  to check.
- When a failed `prepare` cannot restore the previous lock, the answer keeps the original error, adds the
  restore error, and says when the lock still holds the failed call's text. Before, the restore error
  could replace the original one.
- Errors from closing the inbox no longer turn a successful `sync` or `prepare` into a failure.

### [0.4.0] - 2026-10-06

#### Changed

- An approval of `.claude/verify.cmd` now covers one check directory: the directory that contains
  `.claude/`, relative to the top level of its checkout. An identical `verify.cmd` in another directory of
  the same repository needs its own approval. Linked worktrees still share the main checkout's approvals.
  Existing approvals count as top-level approvals: a check below the top level that was approved before
  0.4.0 asks again and needs a new approval. `list` prints a third column for approvals below the top
  level; `revoke` still removes every approval for the repository.
- The approve command the gate prints also pins the `~/.claude` default store
  (`CLAUDE_PLUGIN_DATA=` and `CLAUDE_CONFIG_DIR='<home>/.claude'`, with the home directory the hook
  resolved), so it records into the store the gate reads even when the terminal's `HOME` differs.
- The approval request says the command is for a POSIX shell such as bash or zsh. A path with a backslash
  that shells read differently inside single quotes (before another backslash or a single quote, or at
  the end of the path) gets no command; the request names the path instead.
- `approve` refuses a check directory that cannot be stored (absolute, with a `..` segment, or with a
  control or invisible character) and exits 2.
- Going back to a version before 0.4.0 widens per-directory approvals: an earlier version reads an
  approval for a subdirectory as an approval of the same command in any directory of the repository, and
  rewrites it as a top-level approval the next time it rewrites the store. Revoke such approvals before
  downgrading.

#### Security

- The consent store is never resolved against the working directory. When the value that selects it
  (`CLAUDE_PLUGIN_DATA`, else `CLAUDE_CONFIG_DIR`, else the home directory) is not an absolute path, no
  approval applies, the request offers no command, and `approve`, `revoke` and `list` change nothing and
  exit 2. Before, a relative value let a file inside the repository act as the store and approve the
  repository's own `verify.cmd`.

### [0.3.2] - 2026-10-06

#### Fixed

- The tasks engine no longer reads the clock. The workflow runtime does not allow `Date.now()`, so the
  first successful `sync` ended every real run with "unexpected error". The run-lock refresh is now
  driven by a 10-minute timer.
- A single long implementer or reviewer call no longer lets the run lock go stale: while one runs, the
  engine refreshes the lock every 10 minutes (a heartbeat), and retries after a failed refresh. At most
  one refresh is in flight, and no timer outlives the run.

#### Changed

- The README notes the limits of the heartbeat: it waits for a free agent slot when every slot is busy,
  and timers do not fire while the computer sleeps.

### [0.3.1] - 2026-10-06

#### Fixed

- A bare `takeover` of an unreadable lock no longer leaves the moved-aside copy behind. If writing the
  new lock fails, the old lock is put back; after success, or when another run replaced the lock in the
  meantime (including when the lock path became a link or another unsafe file), the copy is removed.
  Only when the guard cannot be taken to restore the lock, or renaming the copy back fails, is the copy
  kept, and the error names its path after the original error. A failed atomic write leaves no
  temporary file.
- `cannot create guard` errors name the system error code once (`EACCES: permission denied, …`, not
  `EACCES: EACCES: …`).

#### Changed

- The test for a ledger swapped for a FIFO also checks the success case: the listing comes from the
  original file.

### [0.3.0] - 2026-10-06

#### Changed

- `dispatch` commits on `dispatch/<slug>` in `.claude/worktrees/dispatch-<slug>`, never on a `task/…` branch,
  so it can't collide with a run's branches. It refuses a live run's worktrees, and tasks-plan never
  picks a `dispatch` topic.
- Agent-type overrides are recorded in the ledger's `agents` object, so `resume` in a new session uses
  them again. Workflow args still take precedence.
- A takeover names the run it replaces (`prepare <runId> takeover <heldRunId>`). The tasks skill passes the
  run id it showed you, so a lock that changed in the meantime is not replaced.
- A title-only task added to the inbox is stored with `needsAcceptance: true`. The engine blocks it
  without stopping other work, and `retry` asks for its acceptance, proof and budget.
- `verify` and `merge` run the `verify.cmd` committed on the task's base. A branch that changes it in
  any letter case is refused, and an empty one fails.

#### Fixed

- The run lock and its guard: guards always name their owner and are broken only when the owner is gone
  or after 10 minutes, a live holder is never broken, and release removes only its own guard. Every
  ledger write is a read-modify-write under the guard. Overlapping `sync`, `prepare`, `finish`, `status`,
  `merge` and `worktree` calls can no longer undo each other or lose ingested inbox lines.
- `sync` without a run id no longer refreshes the lock. The engine refreshes it at agent boundaries, so
  long batches are not taken over as stale.
- An unreadable or unparsable lock is treated as held by `prepare` (a bare `takeover` still replaces
  it), and another user's lock or ledger is refused. The inbox may be written by others, so a foreign
  inbox is still ingested, but one that cannot be opened is owner-checked. Checked files and the guard are
  read through a single no-follow, non-blocking open, so a FIFO or symlink can neither redirect nor
  block the helper.
- `merge` reports untracked files in the integration worktree as such, not as a conflict, and overlap
  warnings skip merged tasks.
- The engine refuses whitespace and control characters in its path arguments, never splits a surrogate
  pair when shortening text, blocks invalid task ids, and reports a refused `finish` (`locked` in the
  result).
- The skills re-read the lock before they edit a ledger, and cleanup refuses while a run is live and
  collects only worktrees on `task/<topic>/…` branches.

### [0.2.0] - 2026-10-06

#### Changed

- **The verify gate asks before it runs a repository's `verify.cmd`.** A cloned repository is owned by
  you, so ownership checks cannot tell a hostile command apart. The gate now runs a `verify.cmd` only
  after you approved that exact command for that repository. The first time it meets an unapproved one,
  it skips it and prints the approve command once. Paste it exactly as printed into bash or zsh in a
  terminal: its environment prefix selects the store the gate reads. It shows the command with control
  and invisible characters escaped, its line count and hash, and records it only when you type `yes` at
  the terminal. A changed `verify.cmd` needs a new approval, and linked worktrees (registered by git)
  share the main checkout's approval. `verify-consent.js list` and `revoke` manage approvals with the
  same prefix. The real boundary is Claude Code's permission prompt: deny tool calls that run
  `verify-consent.js` or write its store unless you asked for them. **After upgrading, approve
  `verify.cmd` once in each repository where you want the gate to keep running it.** On native Windows
  the approve prompt is not available yet, so the gate does not run `verify.cmd` there.
- The gate also runs on `SubagentStop`, so a subagent working in its own worktree is checked there.
- State is kept per session and project (`claude-verify-<session>-<project hash>.json`), so an edit in
  one repository and a stop in another no longer mix.

#### Fixed

- On timeout the whole process group of the check is ended (SIGTERM, then SIGKILL after 5 seconds), so
  grandchildren of `verify.cmd` no longer linger. On Windows only the direct child is ended.
- The state file is written atomically. An interrupted write can no longer leave an empty file that
  reads as clean, and an unreadable state file of your own counts as dirty.
- A numeric `session_id` no longer disables the gate.
- A group- or world-writable `verify.cmd` is still skipped, now with a one-time warning that suggests
  `chmod 644`.
- `git` and `bash` are started by absolute path from outside the repository, so a program planted in the
  repository can never be picked up.
- Asynchronous errors, including a broken stdout, keep the hook's fail-open promise (exit 0, no
  output).

### [0.1.0] - 2026-10-05

#### Added

- `/tasks-ledger:tasks` plans a JSON task ledger and, on your go, runs the `tasks-engine` workflow; also
  `add`, `resume`, `retry` and `status`.
- `/tasks-ledger:tasks-plan` writes or refreshes `.claude/runs/YYYY-MM-DD-<topic>.json` against
  `schemas/tasks.schema.json` and stops.
- `/tasks-ledger:dispatch` renders the six-part dispatch contract (outcome, proof, constraints,
  deliverable, budget, escalation) for one task.
- `tasks-engine` workflow: one `task-implementer` per task in its own git worktree, `.claude/verify.cmd`
  re-run per task, an independent `reviewer` per task, dependency-ordered local merges and, only when
  asked, one draft PR per task.
- Agents `task-implementer` and read-only `reviewer`, replaceable through the `implementerAgent` and
  `reviewerAgent` workflow args.
- `dispatch-guard` hook: blocks implementer dispatches without a proof or a budget section.
- `verify-gate` hook: runs `.claude/verify.cmd` before a turn ends after edits and blocks that stop once
  when it fails.
- `scripts/tasks-git.js` for every ledger and git side effect of the workflow.

## mockup-loop

### [0.2.2] - 2026-12-24

#### Fixed

- `wait` ends at once (exit 3, superseded) when `stop --clean` deletes its loop directory. Before, it ran
  on to its timeout, up to 10 minutes, and then asked Claude about a loop that was already finished.
- The skill says that an open page's own polling does not keep the local server alive.

### [0.2.1] - 2026-12-15

#### Fixed

- The local server sends the right content type for `.mjs`, source maps, `.woff`, `.ttf`, `.otf`,
  `.gif`, `.ico`, `.avif`, `.mp4` and `.webm`. Before, they went out as `application/octet-stream`,
  so ES modules did not load in a mockup; fonts, images and video now get their proper type too.
- A page that could not read its round when it loaded no longer fails every click until it is
  reloaded by hand: it reloads itself once the server answers, or on the next click.
- After five failed round checks in a row, the page says the server stopped and to tell Claude; the
  notice goes away when the server answers again.

### [0.2.0] - 2026-12-15

#### Added

- `/mockup-loop:click-loop` can show small mockups inline in the chat, in a client that renders
  widgets, with `Pick` buttons that put the pick in your message box.
- Larger mockups (full pages, flows, several files) can become one private artifact, republished
  each round so the link stays the same. Claude asks once per loop before the first upload, and
  mockup data is invented, never copied from fixtures, seeds or databases.

#### Changed

- The local page on `127.0.0.1` is no longer the only surface: it is used when the other two do not
  fit, such as terminal sessions, files that must stay on your machine, or rounds without pressing
  send. A surface you name always wins.

### [0.1.1] - 2026-12-09

#### Changed

- Shows as "Mockup Loop", with a shorter description and a README laid out like the other
  READMEs here (install, requirements, examples, configuration, files it writes, limitations).
  No behaviour changes.

### [0.1.0] - 2026-10-05

#### Added

- `/mockup-loop:click-loop` renders 2-4 UI variants side by side in one local page, records your click
  and builds the next round from it until the design fits, then implements it 1:1.
- `scripts/click-loop.mjs` CLI with `init`, `round`, `serve`, `wait` and `stop`; Node built-ins only.
- `scripts/loop-client.js` client helper, served as `/__loop.js`, with `pick('<id>', '<note>')`.
- Local server bound to `127.0.0.1` only, with Host and Origin checks, `POST`-only picks, bounded input,
  served files confined to the loop directory, and automatic exit after 30 idle minutes or 4 hours.
- No hooks: nothing runs unless the skill is invoked.

## topics-list

### [0.2.4] - 2026-12-24

#### Fixed

- A code block under a second- or third-level entry (indented by 4 spaces or more) belongs to it as a whole,
  as one nested under a topic already did. Before, an added entry could land inside the block, and removing
  the entry left half of the block behind (#67). A block that is never closed, or seems to have lost a fence,
  is still read as text, so it hides no entry after it.
- Adding is refused where the new entry would make such a broken block look whole and hide an entry in it.
- `prune` keeps a finished topic when a code block without its closing fence hides an open entry in it.
- A very long line of backticks in `TOPICS.md` no longer stalls the panel.

### [0.2.3] - 2026-12-24

#### Fixed

- A code block nested under a topic (indented by up to 3 spaces) belongs to it as a whole, also when its
  lines are not indented. Before, an added entry could land inside the block, and removing the entry left
  half of the block behind, which hid the entries after it. Adding is refused where a block is never
  closed.
- A line of inline code in three backticks no longer hides the entries after it.
- `list` and refused edits answer from the file as it is now, not as it was up to 2 seconds ago.
- `gh` is always told to ask `github.com`. With `GH_HOST` set, or a login on another host only, it asked
  that host instead.
- A new entry takes the indentation of the sibling it follows, so in an unevenly indented list it no
  longer nests under that sibling.
- The note about a `TOPICS.md` that is a link or cannot be read goes away once that is no longer so.
- An auto-ticked entry you reopened stays open after a rename of it or of a topic above it.
- Edits a subagent makes through the topics tool are announced to the main conversation.

### [0.2.2] - 2026-12-15

#### Fixed

- A zero-padded token such as `#007` now gets the state of issue 7 on GitHub and GitLab (#41).
- On GitLab, only an HTTP 404 answer marks a link as not found. Before, any `404` in glab's output
  did, such as an issue number in an error message (#41).
- A refresh that fails or stops early keeps the states it could not look up, instead of clearing
  every chip until the next refresh. Only states the refresh did fetch can auto-tick an entry.
- GitLab links are looked up 4 at a time, and no new lookup starts after 30 seconds. A note says
  when that limit or the 40-link cap left links out; GitHub notes its 100-link cap the same way.
- The `expect` guard of the topics tool accepts an entry's text as it was shown (capped at 200
  characters, code fences rewritten), so long entries are no longer always refused.

### [0.2.1] - 2026-12-09

#### Changed

- Shows as "Topics List", with a shorter description and a README laid out like the other
  READMEs here (install, requirements, examples, configuration, files it writes, limitations).
  No behaviour changes.

### [0.2.0] - 2026-12-09

#### Changed

- The plugin is renamed from `topics` to `topics-list`; install it as `topics-list@tulgs61-plugins`.
  The `/topics` command, the panel and `TOPICS.md` keep their names; the fallback skill is
  `/topics-list:show`. The marketplace lists the old name under `renames`, so updating it moves the
  enabled state and the `forgeHosts` setting to the new id. If the plugin is missing after the update,
  run `claude plugin install topics-list@tulgs61-plugins`; the settings are kept.
- Claude Code derives the tool's name from the plugin id, so the tool is now `mcp__topics-list__topics`
  (was `mcp__topics__topics`); a permission rule written for the old name no longer matches. The
  panel's saved view is kept under the new id as well, so it forgets once which entries were unfolded.

### [0.1.0] - 2026-12-08

#### Added

- A topics list per repository, `TOPICS.md` at the root of the main checkout and shared by its
  worktrees: topics, features and steps as a nested Markdown checklist that the user and Claude both
  edit.
- A side panel with fold and unfold, tick, add, rename, delete with a confirmation, and a status chip per
  issue or PR link. `/topics [add <text> | prune | undo | refresh]` opens it.
- The `mcp__topics__topics` tool for Claude (`list`, `add`, `check`, `uncheck`, `rename`, `remove`,
  `prune`), a system prompt section with the rules while the file exists, and a note with the changed
  list ahead of the next prompt when someone else edited it.
- Live GitHub (`gh`) and GitLab (`glab`) state for `#n` and `!n` tokens, and entries that tick
  themselves once all their links are merged or closed. Only `github.com`, `gitlab.com` and the hosts
  listed in the `forgeHosts` setting are asked.
- Version-checked writes that re-apply an edit after a concurrent write, edits by path checked against
  the entry's text, and `/topics undo` after a delete or prune while nothing else changed since.
- The `/topics:show` skill as a fallback where the panel and tool do not load.

#### Security

- A `TOPICS.md` that is a symbolic link, not a regular file, or resolves outside the repository root is
  never read or written.
