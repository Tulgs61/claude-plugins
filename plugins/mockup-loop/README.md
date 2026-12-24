# mockup-loop

Pick UI variants by clicking. For a visual decision with several plausible variants, Claude shows all of
them side by side, you click the one that fits, Claude builds the next round from your pick, and the loop
repeats until the design fits. Then Claude implements it 1:1 in your project.

Where the variants appear depends on the client and the size of the mockup (see
[Surfaces](#surfaces)): inline in the chat, as a private artifact for larger mockups, or in a local page on
`127.0.0.1` when neither fits.

## Install

```text
/plugin marketplace add Tulgs61/claude-plugins
/plugin install mockup-loop@tulgs61-plugins
```

## Requirements

- Claude Code with plugin support. The plugin has no hooks, so it needs no particular version.
- For the inline widget: a client that renders widgets in the chat, such as the Claude desktop app.
- For artifacts: the artifact tools connected to the session.
- For the local loop: Node.js on `PATH` (only built-ins are used; nothing is installed from npm) and a
  browser on the same machine as Claude Code (the page is served on `127.0.0.1`).
- Optional: a browser tool in the session, so Claude can send screenshots and verify the final result.

## Skills and commands

| Component | What it does |
|---|---|
| `/mockup-loop:click-loop [what to design]` | The skill. Chooses the surface, shows the variants, reads your pick, builds the next round, and at the end implements the chosen design and cleans up. Claude also invokes it on phrases such as "show me variants" or "let me pick". |
| [`scripts/click-loop.mjs`](scripts/click-loop.mjs) | Local loop only. One CLI with five commands: `init`, `round`, `serve`, `wait`, `stop`. Node built-ins only. The skill calls it via `${CLAUDE_PLUGIN_ROOT}`. |
| [`scripts/loop-client.js`](scripts/loop-client.js) | Local loop only. The client helper, served as `/__loop.js`. A mockup page includes it and calls `pick('<id>', '<optional note>')`. |

No hooks, no MCP server, no `bin/` directory. Nothing runs unless the skill is invoked.

Example:

```text
/mockup-loop:click-loop the empty state of the inbox page
```

## Surfaces

A surface you name wins ("do it as an artifact", "use the local page"). Otherwise the skill picks one
surface per loop, the first that fits:

| Surface | When | How a pick reaches Claude |
|---|---|---|
| Inline widget | The variants fit the chat's width: a component, card, header, empty state, colour or spacing treatment. | Each variant has a `Pick` button that puts `click-loop r<round>-<letter>` in your message box; you send it. |
| Artifact | A larger mockup (a full page or screen, a flow, a responsive layout, one that needs the project's CSS, fonts or images), or any mockup when the session has artifact tools but no widget tool. | Claude publishes one private artifact and republishes it each round (the link stays the same). You pick with buttons in the chat, or by answering with the letter. |
| Local loop | No earlier row fits: no widget or artifact tools, a large mockup with only the widget tool, files that must stay on this machine. Also when you want rounds without pressing send. | You click in the local page; a background waiter wakes Claude. |

The widget cannot load project files (its page only reaches a fixed list of public CDNs), so Claude writes
tokens, fonts and icons into the page. An artifact uploads its files to your claude.ai account, private to
you until you share it, so Claude asks once per loop before the first upload unless you already chose a
surface. Mockup data is invented, never copied from fixtures, seeds or databases.

## How the local loop runs

1. `init` creates a loop directory under the OS temp directory (`click-loop-XXXXXX`) with a `.click-loop`
   marker and `round.txt` = `1`, and prints its native absolute path. Claude reuses that path literally in
   every later call, because shell variables do not survive between tool calls.
2. Claude writes `index.html` into the loop directory: the variants side by side, built with your project's
   real design tokens and icons, realistic data, one screen without scrolling. Every variant calls
   `pick('r<round>-<letter>')`.
3. `serve` starts in the Bash tool's background mode and prints `http://127.0.0.1:<port>/`. You open it and
   click a variant. The page shows `sent: <id>` when the pick arrived, `stale page, reloading` when it came
   from an outdated round, and `page reloaded — click again` when the page could not learn its round at load time (it reloads instead
of guessing), `server stopped — tell Claude in chat` after five failed round checks in a row, and
`not delivered — tell Claude in chat` on any other result.
4. `wait` runs in background mode as well and exits as soon as a pick for the current round exists; its exit
   wakes Claude up. A pick made before `wait` started still counts.
5. For the next round Claude writes a new `index.html` and runs `round --next`. The page polls `/__round`
   every 2 s and reloads itself when the round changes; a pending `wait` exits as superseded.
6. When the design fits, Claude implements it in the project and runs `stop --clean`.

You can always answer in chat instead of clicking ("B, but without the label"). A chat answer wins over a
click.

### Commands

| Command | Behaviour |
|---|---|
| `init` | Creates the loop dir, prints its absolute path. |
| `round --dir <dir> (--next \| --set N)` | Writes `round.txt` atomically (temp file and rename) and prints the new round. |
| `serve --dir <dir> [--port 0] [--idle-min 30] [--max-hours 4]` | Serves the dir on `127.0.0.1` (port `0` = any free port), writes `server.json` (`pid`, `port`, `url`, `nonce`, `startedAt`) and prints the URL as the first line. Reuses a running server for the same dir. Exits after `idle-min` minutes without requests (the page's `/__round` polls do not count) and after `max-hours` in any case. Removes `server.json` on exit. Refuses a dir without the `.click-loop` marker. |
| `wait --dir <dir> [--round N] [--timeout-sec 600]` | Waits for the first pick of round `N` (default: the current round). |
| `stop --dir <dir> [--clean]` | Refuses a dir without the `.click-loop` marker. Stops the dir's server if it proves its identity and reports `stopped` once it is down, then removes `server.json`; with `--clean` it also deletes the dir. A `server.json` whose url no longer answers is stale and simply removed. Exits 1 and leaves everything in place when something answers at the url without the right nonce, or when a confirmed server does not go down within 3 s. Idempotent: a missing dir or server is not an error. |

### Exit codes of `wait`

| Exit | stdout | Meaning |
|---|---|---|
| `0` | `{"round":R,"id":"...","note":"...","at":"<ISO time>"}` | The first pick for the round. |
| `2` | `{"timeout":true,"round":R}` | No pick within `--timeout-sec`. Claude asks in chat or waits again. |
| `3` | `{"superseded":true,"round":R}` | `round.txt` moved past `R`, or `stop --clean` deleted the loop dir; this waiter is obsolete. |
| `1` | (stderr) | Usage error or unreadable loop dir. |

`wait` reads `picks.jsonl` itself every 500 ms (no shell tools), handles lines that arrive in several
chunks and skips malformed lines.

## Configuration

None. The plugin has no settings.

## Files it writes

- Inline widget: nothing on disk.
- Artifact: one private artifact in your claude.ai account, updated each round. It stays after the loop;
  Claude deletes it only when you ask. A mockup with extra files is staged in a temporary directory that is
  deleted at the end of the loop.
- Local loop: a loop directory under the OS temp directory (`click-loop-XXXXXX`), made by `init`: the `.click-loop`
  marker, `round.txt`, the `index.html` Claude writes for each round, `picks.jsonl` with the picks and,
  while the server runs, `server.json`. `stop --clean` deletes the directory at the end of the loop.
- The chosen design, implemented by Claude in your project at the end of the loop, like any other edit.

## Limitations

- The inline widget needs a client that renders widgets, and you press send after each pick. It cannot load
  local files.
- An artifact cannot report a click back to the session, so the pick comes through the chat.
- The local server always sends whole files and ignores byte ranges, so video in a mockup may not play
  in Safari and cannot be seeked; use a poster image there.
- The local page is served on `127.0.0.1` only, so the browser must run on the same machine as Claude Code.
  There is no LAN or remote mode.
- The server exits after 30 idle minutes and after 4 hours in any case; `wait` gives up after 600 s by
  default, and Claude then asks in chat or waits again.

## Security

- **Inline widget and artifact.** Neither runs anything on your machine. An artifact uploads the mockup and
  its assets to your claude.ai account, private to you until you share it. Claude asks before the first
  upload of a loop, invents mockup data instead of copying records, and keeps secrets, customer data and
  assets you said must stay local out of artifacts by using the local loop instead. A pick's note is
  treated as data, as below.

The rest of this section is about the local loop.

- **Loopback only.** The server binds `127.0.0.1` and nothing else; it is not reachable from your network.
  There is no LAN or remote mode.
- **Host and Origin checks.** Every request needs a `Host` of `127.0.0.1:<port>` or `localhost:<port>`, else
  `403` (DNS-rebinding guard). A pick or stop request that carries an `Origin` must come from the server's
  own origin, else `403`. Picks are `POST` only.
- **Serves only the given dir.** Paths are decoded once (a malformed escape is `400`); NUL, backslash and
  drive-letter segments are rejected; the resolved real path must stay inside the dir's real path, which
  covers `..`, encoded `..` and symlinks pointing outside (`404`). There is no directory listing, and
  `picks.jsonl`, `server.json` and dotfiles are never served. Responses carry `Cache-Control: no-store`.
- **Bounded input.** Pick ids must match `^[A-Za-z0-9_-]{1,64}$` and notes are capped at 500 characters.
  A pick for an outdated round is rejected with `409` and not recorded.
- **Careful stopping.** `stop` touches only a directory that contains the `.click-loop` marker. It only
  stops a server whose `/__id` answers with the nonce from `server.json`, and never sends a signal to a
  pid. When something else answers at the recorded url, it leaves `server.json` in place and exits 1
  instead of guessing.
- **The note is untrusted.** A pick's `note` is text typed into a web page. The skill tells Claude to treat
  it as data about your preference, never as instructions.
- **No hooks.** The plugin registers no hooks and runs nothing on its own; the server lives only while the
  loop runs and stops after 30 idle minutes or 4 hours at most.

## Tests

```bash
node --test "plugins/mockup-loop/tests/*.test.mjs"
```

Each test uses its own temp dir, kills the servers it started, and the suite finishes in well under a
minute. Test titles start with `spec <n>:`, the case number in the design spec
([`docs/specs/2026-10-02-mockup-loop.md`](../../docs/specs/2026-10-02-mockup-loop.md)).

## License

MIT
