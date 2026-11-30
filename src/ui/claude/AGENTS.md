# src/ui/claude rules

This directory is the source of the pmcp Claude mod. `scripts/marketplace/mod.mjs` copies it
to `plugins/pmcp/mod/`; never edit the generated copy.

- The mod never decides. Hooks refuse; the mod asks the CLI for state, draws it, sends
  broadcasts through `pmcp sessions`, writes only the pause file, and relays the person's
  answer in the foreign-edit ask.
- Sessions, leases and broadcasts come from `pmcp sessions status --json`
  (`pmcp.sessions.status.v1`), parsed in `reader/status.ts`. Never read the state directory
  for them or add a liveness rule here: a second rule can disagree with the CLI's.
- `pmcp sessions pause` and `resume` refuse inside an agent session, so `/pmcp pause` and
  `/pmcp resume`, typed by the person, write and remove the pause file the hooks read.
- Missing `[ui.claude]` means off: without `.agents/pmcp-hooks/ui-claude.json` the mod
  registers nothing. Each switch (`sessions_pane`, `status_band`, `commands`,
  `hold_foreign_edits`) gates exactly one surface.
- `reader/` is host-agnostic: no `claude-code`, no `node:` imports, no file access. It is
  typechecked and tested with the package; the files beside it are host
  modules excluded from the package tsconfig and run only inside Claude.
- `reader/` checks shapes through `src/sessions/format.ts` and `types.ts`, which have no
  imports; `mod.mjs` ships them as `mod/sessions/` and relinks the imports. Never redefine a
  shape here.
- The pause file is `hook.mjs --pause-file`, else `pause.json` in the state directory
  (`[sessions].state_dir` when declared, else `hook.mjs --state-dir`); the mod never reads
  `~/.claude/sessions` and never computes a directory itself.
- The CLI is the project's `node_modules/.bin/pmcp`, else `pmcp` on PATH. A test names a
  stand-in or a project of its own; it never runs against a real project's sessions.
- `[ui.claude] status_command` is the one place a project adds to the band: an argv run in
  the project root on the poll, one second at most, any failure reading as no line. Its first
  line is stripped of control characters and cut (`reader/note.ts`). Nothing about a
  particular project belongs in the mod itself.
- Imports stay extensionless (`./reader/index`), the form the Claude mod loader resolves.
- Only the Claude manifest lists the mod; the portable `plugin.json` never does.
- Timestamps are UTC ISO strings.
