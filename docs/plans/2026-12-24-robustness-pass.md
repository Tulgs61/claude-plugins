---
status: done
issue: "#48"
branch: fix/verify-script, fix/mockup-loop-wait, fix/tasks-ledger-robustness, fix/topics-list-robustness, fix/session-handover-robustness
pr: "#63, #64, #65, #66, #68"
---

# Robustness pass: defects found by a full audit

## Problem

The suite is green (983 tests), but three independent audits of the shipped code at 05e660d found
defects it does not cover. Every item below was reproduced or traced to the lines named. Fixes only: no
redesign, no renamed command or file.

Paths are relative to each plugin.

## A. Repository checks (no release)

1. `scripts/verify.mjs --only <dir>` passes when `<dir>` has no tests (#48).
2. `verify.mjs` skips files with non-ASCII names (`git ls-files` quotes them) and, started in a
   subdirectory, checks only that subdirectory.
3. `CONTRIBUTING.md`/`README.md` list checks `verify.mjs` already runs; the plan of 0.10.0 is still
   `in-progress`.

## B. tasks-ledger 0.10.1

| # | Defect | Fix |
|---|---|---|
| 1 | `workflows/tasks-engine.js` `ops('prs')` is outside any try: a usage limit there crashes the workflow, `finish` never runs and the lock stays | catch `AgentsUnavailable`, set `stopped` to the pause reason, go on to `finish` |
| 2 | `prepare` runs the ledger's `setup` in a foreground Bash call and is cut off at the tool's limit | add `prepare` to `LONG_OPS` (runs through `ops-detach.js`) |
| 3 | `cleanup` removes a task branch that an unfinished task still starts from; that task can never start again | keep the branch (and its worktree) with the reason `needed by <ids>` |
| 4 | `prepare` accepts a `verify.cmd` that is committed locally but missing on the start ref (`origin/<base>`); two paid implementer attempts, then a block | after `resolveStartRef`, fail when the start ref has no non-empty `.claude/verify.cmd`, and say to push it |
| 5 | A lost relay answer to `verify` counts as failed work and starts an implementer; a second verify can run beside the first | repeat once with the same detached output file; a second loss blocks without an implementer |
| 6 | A merge that landed but whose answer was lost is recorded as `blocked` over `merged` | `status <id> blocked` is refused for a `merged` task; the engine then reports the task as merged |
| 7 | Helper `warnings` (failed fetch, overlapping files, lost inbox lines) are dropped | log them and return them as `warnings`; `tasks-run` reports them |
| 8 | `rules/conventions.md` says approving does not work on native Windows (it does since 0.5.1) | correct it |
| 9 | `skills/tasks-run/SKILL.md` always reports "nothing was blocked" for a paused run | name the tasks in `blocked` |
| 10 | The pause reason is added twice when a task was set aside, cutting off the resume hint | prepend only when the wait ran out at `finish` |
| 11 | The `UNFINISHED WORK` note repeats in later prompts | clear `place.dirty` after the first implementer |
| 12 | `hooks/verify-gate.js` reads its state, runs the check for minutes, then deletes the state: an edit made meanwhile is lost and a broken tree passes | every edit writes a new random token; after the check the state is removed or its failure count written only while the token is unchanged |
| 13 | `verify-gate.js` waits for `close`, so a check that exits 0 but leaves a background process holding stdout hangs 3 minutes and counts as failed | on `exit`, allow a short grace for the pipes, then use the real exit status and end the leftover group |
| 14 | `findCheck` walks the path as spelled; a cwd that is a symlink into a subdirectory finds no check and says nothing | walk the real path |
| 15 | `realPathOf` keeps a wrong letter case on macOS, so the edit marks another project | `fs.realpathSync.native` first |
| 16 | `verify-consent.js revoke <submodule>` leaves approvals of checks in its subdirectories active | also drop entries whose `repo` lies inside the directory named when the identity is that fallback |
| 17 | `rules/conventions.md` says the gate asks once per session and project; it is per check directory | correct it |
| 18 | `dispatch-guard.js` says "no PROOF" when only the label's form is wrong | name the form: a line starting with `PROOF:` / `BUDGET:` |

## C. topics-list 0.2.3

| # | Defect | Fix |
|---|---|---|
| 1 | `core.mjs` `subtreeEnd` ignores code fences: add lands inside a nested block, remove leaves half of it and hides later entries | `parse` marks fence lines with their block's opening indentation; `subtreeEnd` uses that for the whole block, and `tree` ignores the inside |
| 2 | `list` and refused edits answer from a cache up to 2 s old | poll before answering |
| 3 | `gh` is called without `--hostname` for github.com and asks `GH_HOST` | always pass it |
| 4 | A new entry copies the first sibling's indentation but goes after the last | copy the last sibling's |
| 5 | A refusal note stays after the file recovers or disappears | clear it when the refused state ends and at session start |
| 6 | Renaming an entry or its parent auto-ticks a reopened entry again | carry the remembered keys over on rename |
| 7 | A subagent's tool call marks the list as seen by the main conversation | ignore calls with an `agentId` |
| 8 | `core.d.mts` lacks `eol`; `foldDone` is used by no code | fix the type, remove the option |

## D. mockup-loop 0.2.2

1. `scripts/click-loop.mjs` `wait` runs to its timeout after `stop --clean` deleted the loop dir: end at
   once as superseded (exit 3) when the dir or its marker is gone.
2. `SKILL.md`: the page's own polling does not count as a request for the idle limit.

## E. session-handover 0.3.3

1. `hooks/session-start-context.js`: `status: done  # comment` in a plan counts as active; strip a YAML
   comment from the value.
2. Same file: a fence opened on a list-marker line (`1. ```bash`) is not seen, its closing line then
   opens a block that swallows later headings; accept a list marker before an opening fence.
3. `README.md` and the hook's header say it prints nothing on any error; name the unreadable-handover
   notice.

## Does not change

Lock rules, relay check, merge logic, review loop, file formats, command names, settings. Windows CI
(#47) stays open: the user deferred it on 2026-12-15.

## Delivery

One branch and PR per section, each with regression tests that fail before the fix, `node
scripts/verify.mjs`, an independent review, then merge to `main` as the user asked, with green CI on
the merge commit and the release tags checked.

## Changed during implementation

- B2: a second `prepare` of the same run is refused while the first still runs, and a `prepare` whose run
  ended meanwhile writes nothing (both only became possible with the detached `prepare`).
- B3: `-base` branches of unfinished tasks are kept too.
- B12: the gate compares the state file's inode and modification time instead of a token, so the file's
  format stays as it is. A check that fails while the file changed still blocks, and counts as one failure.
- B15: `verify-consent.js` resolves paths the same way as the gate. On Windows both keep the old lookup, since
  the native one also expands short names and mapped drives.
- B16: entries are matched by the git root their `repo` lies in.
- C1: `topics-links.js` of session-handover follows the same rule (parity test); adding is refused where
  the entry would land in a block that is never closed.
- C6: renaming one of two entries with the same text drops the old key, which would name the other one.
- E2: a fence on a list line follows CommonMark: it is read relative to the item's text, and the first line
  not indented that far ends the item and its block.
- C1: a block that is never closed, or holds an entry less indented than its fence, is not treated as one
  unit, so `remove` and `prune` never take later entries along. Blocks indented by more than 3 spaces are
  left for #67.
