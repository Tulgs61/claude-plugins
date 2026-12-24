---
status: in-progress
issue: "#67"
branch: fix/topics-deep-code-blocks
---

# Code blocks under second- and third-level entries of TOPICS.md

## Problem

`parse` accepts a fence indented by at most 3 spaces. A block under a second- or third-level entry starts at
4 or more and is read as plain text: `add` can write into it and `remove` leaves half of it behind.

## Change

In `parse` of `plugins/topics-list/hooks/core.mjs` and `plugins/session-handover/scripts/topics-links.js`:

- A fence may be indented by up to 3 spaces more than the text of the entry it is nested under. Its block then
  carries the fence's indentation, as blocks indented by up to 3 spaces do since 0.2.3.
- Blocks indented by up to 3 spaces are read exactly as before, and win: a deep block never contains such a
  fence. So an entry that was read before can only be hidden inside a deep block that looks whole.
- `deepBlock` decides that before anything is hidden. A deep fence is text, as before, when it is never closed
  or an entry less indented than it comes before its closing fence.
- When a line inside looks like an entry, the block must also hold no other fence, have both fences indented
  alike, and be followed by an even number of fences up to the next less indented entry. Otherwise one fence is
  missing, and pairing the rest up would hide real entries.
- `prune` keeps a topic with an open entry hidden by a broken block. Such a block can now follow a deep one
  that used to end the topic early.

Two missing fences can still look like one whole block with a sample list in it; that input is ambiguous.

## Files

Both parsers, their tests, `tests/topics-links-parity.test.mjs` (fixtures and generated lists), both
`plugin.json`, `marketplace.json`, `CHANGELOG.md`.

## Does not change

Blocks indented by up to 3 spaces, the file format, the tool's operations.
