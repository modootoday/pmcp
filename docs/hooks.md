# Hooks

[Back to the overview](../README.md)

`[hooks]` in `pmcp.toml` compiles guards, checks and session bookkeeping into one hook bundle that
every targeted runtime runs on its tool calls. The other tables are in the
[pmcp.toml reference](project-configuration.md).

`pmcp project` compiles `[hooks]`, `[sessions]`, `[git]` and `[logging]` into
`.agents/pmcp-hooks/policy.json`, copies the hook beside it as `hook.mjs` (a
small loader) and `hook-body.mjs`, and registers `hook.mjs` in
`.claude/settings.json` and `.codex/hooks.json` for the events the declared
features use. Gemini, Antigravity, Grok and OpenCode are opt-in: name them in
`[hooks] targets` and pmcp registers the same hook in their files (see
[Runtime support](#runtime-support)). `pmcp.lock` pins the hash of `policy.json`; the hook refuses to
act on a policy that does not match it, so every policy change is a reviewed
projection. When `pmcp.lock` itself cannot be read, as when a merge leaves git
conflict markers in it, no guard can be verified, so the hook refuses every tool
call except its repair: a read, an edit or write of `pmcp.lock` alone, and
`git show <rev>:pmcp.lock > pmcp.lock`, `git checkout [<rev>|--ours|--theirs]
[--] pmcp.lock` or `git restore [--source=<rev>] [--] pmcp.lock`. The refusal names
the line with the first marker and those commands; `pmcp project --check` and
`pmcp doctor` report the same. Codex shows changed entries under `/hooks` as needing review;
untrusted hooks do not run. Each Codex, Claude and Grok entry carries a
`statusMessage` such as `pmcp session start` or `pmcp before tool`: Codex
lists hooks under that name, and Claude and Grok show it while the hook runs.
Gemini entries keep their `name` (`pmcp-<event>`), which is part of the
identity Gemini trusts.

The hook keeps two per-user caches under `$XDG_CACHE_HOME/pmcp` (default
`~/.cache/pmcp`), never in the project: Node's compile cache for the body
(`hook-compile/`) and the last integrity verdict per `policy.json`
(`hook-verified.json`). A verdict is reused only while neither `policy.json`
nor `pmcp.lock` has been written since. Either cache can be missing or
unwritable without changing a decision; `PMCP_HOOK_COMPILE_CACHE=off` turns the
compile cache off.

Every feature is opt-in: a table that is missing turns its feature off, and a
declared table, even an empty one, turns it on. The exceptions are documented
where they apply: declared `[git]` features detect git (`enabled = "auto"`), and
logging falls back to its defaults rather than to no logging. The bundle is
projected only when `[hooks]` declares guards or checks, a `[sessions.*]`
feature table is declared, `[git.shared_checkout]` or `[git.worktrees.sync]` is
declared, `[git.mainline.deliver]` keeps `refuse_direct_push`, or
`[host.lease]` lists `heavy` commands.

The `host.lease` guard holds agents to the [host lease](project-configuration.md#host-lease):
a shell step whose argv starts with a `[host.lease] heavy` prefix and is not
wrapped in `pmcp heavy --` is reported, in the mode `[host.lease] guard` names
(`observe` by default; `deny` refuses with the wrapped command to run instead).
A step that sets `PMCP_HEAVY_DISABLE=<reason>` passes.

## `[hooks]`

| Key                  | Type         | Default                                        | Meaning                                                                                                                                                                 |
| -------------------- | ------------ | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `targets`            | list         | `[targets] tools` limited to `claude`, `codex` | Runtimes that receive the hook bundle: `claude`, `codex`, `gemini`, `antigravity`, `grok`, `opencode`. The last four are used only when listed here.                    |
| `ask_fallback`       | string       | `"deny"`                                       | What an ask becomes on a runtime without ask (Codex, Gemini, Antigravity, Grok, OpenCode): `deny`, `warn`, or `refuse` to make projection fail while any guard may ask. |
| `error_log`          | bool or path | `true`                                         | `true` writes JSONL logs under the state directory's `logs/`; a project-relative path writes one file there instead; `false` turns hook logging off.                    |
| `emergency_off_file` | path         | none                                           | While this file exists every guard passes. `~`, `$HOME/` and absolute paths are allowed; other paths are relative to the project.                                       |

## `[hooks.guards.<group>.<name>]`

Each built-in guard is one table. `mode` is the only key the option-less
guards take; an unknown option is an error. Modes: `deny` and `ask` replace
the guard's verdict with that mode, `warn` turns the reason into context the
agent reads, `off` drops the guard, and `graded` keeps the guard's own split
between ask and deny. `observe` runs the guard and logs what it found but gives the runtime
nothing, no verdict and no context, even when the guard fails; use it to run a guard
beside a hook it will replace and compare. Every guard writes one debug log line per
call: `policy`, `session`, `verdict` (what the call got) and, under `data`, `raw`
(what the guard found: `allow`, `ask` or `deny`), `mode`, `tool` (the tool kind) and
`native` (the runtime's tool name), never the command, the reason or the prompt. A call
an `observe` or `warn` guard found something in but let through is written at info
instead, so `pmcp hooks report --switch-check <guard>` counts a week of observe at the
default log level.

| Table                                      | Default mode | Modes                                 | Refuses                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------ | ------------ | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[hooks.guards.shell.in_place_edit]`       | deny         | deny, ask, warn, observe, off         | `sed -i`, `perl -i`, `awk -i inplace`: edits without a diff.                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `[hooks.guards.shell.heredoc]`             | deny         | deny, ask, warn, observe, off         | Heredocs and here-strings, whose body the shell expands silently.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `[hooks.guards.shell.stdin_interpreter]`   | ask          | deny, ask, warn, observe, off         | An interpreter reading its program from stdin (`python3 -`, `cat x.py \| python3`).                                                                                                                                                                                                                                                                                                                                                                                                    |
| `[hooks.guards.shell.compose_teardown]`    | deny         | deny, ask, warn, observe, off         | `docker compose down`, and `stop`, `rm` or `kill` with no service named: they hit every service.                                                                                                                                                                                                                                                                                                                                                                                       |
| `[hooks.guards.shell.secret_exfiltration]` | graded       | deny, ask, warn, observe, off, graded | Reading a credential asks; sending one over the network, or changing a live one, denies.                                                                                                                                                                                                                                                                                                                                                                                               |
| `[hooks.guards.shell.host_approval]`       | deny         | deny, ask, warn, observe, off         | `host approve`, and commands or edits touching the host approvals directory. On by itself when `[host]` is declared.                                                                                                                                                                                                                                                                                                                                                                   |
| `[hooks.guards.shell.runaway_regex]`       | deny         | deny, ask, warn, observe, off         | A grep pattern that can hold a core for minutes: a repetition count over the threshold (`\{0,2500\}`, `{0,2500}` with `-E` or `-P`), or a `-P` group quantified inside a quantifier such as `(a+)+`. ripgrep (`rg`) matches in linear time and is never refused.                                                                                                                                                                                                                       |
| `[hooks.guards.shell.self_matching_wait]`  | observe      | deny, ask, warn, observe, off         | A `while`, `until` or `for` loop that polls with `pgrep -f`, `pkill -f`, `pidwait -f` or `ps \| grep` (also inside `$( )` or `bash -c`): the pattern matches the shell running the loop, whose command line holds it, so the wait may never end. `ps -p`, `ps -C` and `pgrep` without `-f` pass. The reason points to `pmcp wait --pid`, `pmcp wait --until no-process:<text>` and `pmcp heavy wait <ticket>`. Starts in observe; set `mode = "deny"` once a week of hits is measured. |
| `[hooks.guards.git.push_without_verify]`   | deny         | deny, ask, warn, observe, off         | A `git push` that skips its hooks: `--no-verify`, a `core.hooksPath` set by `-c` or `--config-env`, or `GIT_CONFIG_PARAMETERS` / `GIT_CONFIG_COUNT` set on the command.                                                                                                                                                                                                                                                                                                                |
| `[hooks.guards.git.forced_branch_move]`    | deny         | deny, ask, warn, observe, off         | Forcing a branch that is checked out in another working tree.                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `[hooks.guards.git.discard_work]`          | graded       | deny, ask, warn, observe, off, graded | `git reset --hard`, `git checkout` of paths (or `-f`), `git restore` of the working tree, `git clean -f` and `git stash` other than `list` and `show`. Graded: denied when aimed at the main checkout of a repository that has linked worktrees (the shared checkout) or at another session's worktree, a warning in the session's own worktree or a repository without linked worktrees.                                                                                              |
| `[hooks.guards.git.gate_bypass_env]`       | deny         | deny, ask, warn, observe, off         | Setting a named gate-bypass variable where it takes effect, and optionally `--no-verify` on any git command.                                                                                                                                                                                                                                                                                                                                                                           |
| `[hooks.guards.git.stage_all]`             | deny         | deny, ask, warn, observe, off         | `git add -A`, `git add .`, `git commit -a` and similar; stage explicit paths.                                                                                                                                                                                                                                                                                                                                                                                                          |
| `[hooks.guards.git.kinetic_switch]`        | deny         | deny, ask, warn, observe, off         | `arks kinetic enable` or `disable` and `arks init --kinetic` in a repository with linked worktrees, and `arks ws spawn` or `sandbox fork` there while Kinetic is off: they write the shared `.git/config` and Kinetic state, so they change every worktree at once.                                                                                                                                                                                                                    |
| `[hooks.guards.pmcp.operator_verbs]`       | deny         | deny, ask, warn, observe, off         | The operator verbs: `pmcp sessions pause` and `resume`, `pmcp heavy --now` and `promote --now`, `pmcp heavy cancel --force`, `pmcp git deliver --during-pause`, and setting `PMCP_HEAVY_NOW`, `PMCP_OPERATOR_TOKEN` or the lease skip `PMCP_HEAVY_DISABLE=operator`. On by itself with any session feature.                                                                                                                                                                            |

The `git.*` guards, `[git.mainline.deliver]` and the pause read `arks`, a git-compatible CLI,
as they read `git`. Its Kinetic verbs add three rules: `push` and `lane push` with `--onto`
naming the mainline are refused like a push to it, `kinetic disable --purge` counts as
discarding work, and during a pause any Kinetic verb other than `sl`, `revset`, `help`,
`conflict list`, `conflict inspect`, `op log` and `kinetic status` counts as a change.

Options:

- `[hooks.guards.shell.secret_exfiltration]`: `extra_secret_paths` (list of
  case-insensitive regular expressions, default `[]`), and
  `[[hooks.guards.shell.secret_exfiltration.value_commands]]` entries for a
  CLI that prints or publishes secret values: `binary` (required), `read`
  (verbs that print a value, so reading asks) and `publish` (verbs that change
  a live value, so they deny). Built in are `.env` files, `.dev.vars`, private
  keys, `.npmrc`, `.netrc`, `auth.json` and service-account files; a file whose
  name merely contains "secret" or "credential" is not one, so list such files
  in `extra_secret_paths`. Only a file a command reads counts: a search
  pattern, a sed or awk script, a jq filter or `-e` code that mentions `.env`
  does not.
- `[hooks.guards.shell.runaway_regex]`: `threshold` (the largest repetition
  count allowed, 1 to 32767, default `255`), `allow_timeout` (default `true`: a
  grep run under `timeout <n>` is bounded and passes) and
  `only_matching_wildcards` (default `false`: also refuse `-o` with more than
  one `.*`, which is slow on long lines but often harmless). It reads `grep`,
  `egrep`, `zgrep` and `git grep`; `fgrep` and `-F` patterns are literal. The
  refusal suggests `grep -n` to find the line and `sed -n 'N,+K p'` to print
  around it, `rg`, a smaller count, or `timeout 20`. A command the parser cannot
  read passes.
- `[hooks.guards.git.gate_bypass_env]`: `names` (variable names, default `[]`)
  and `no_verify` (boolean, default `true`).

A mention is not a match: commands are parsed with the shell's grammar into the
steps they run, so `git commit -m "never git push --no-verify"` and
`echo 'cat <<EOF'` pass. The parser reads lists (`;`, `&`, newlines), `&&` and
`||`, pipelines, subshells, `{ }` groups, `if`, `while`, `until`, `for`, `case`,
`[[ ]]`, `(( ))`, function definitions, redirections, here-documents, quoting and
command, process and backtick substitutions. Each step runs in the directory the
`cd` and `pushd` before it led to, within its own shell: a `cd` inside `( )`, a
pipeline stage or a background job stays there. A `$NAME` the shell expands
takes the value the command set `NAME` to as plain text, so `W=/x; git -C $W push`
is judged in `/x`; a new shell (`bash -c`) sees only exported names. A command
that is not shell syntax is
refused by every guard that fails closed, since the shell would run the lines
before the error.

## `[[hooks.guards.custom]]`

A project command that decides like a built-in guard: a script under
`.agents/guards/`, or an installed program pinned by its version.

| Key          | Type      | Default          | Meaning                                                                                                                                                                                                                                                                                       |
| ------------ | --------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`       | string    | required         | `^[a-z0-9][a-z0-9-]*$`, unique across custom, shell and edit entries.                                                                                                                                                                                                                         |
| `command`    | argv list | required         | Without `version`, the first or second element is the script, which must exist inside `.agents/guards/`; its sha256 is pinned in `policy.json`. With `version`, the first element is the program, found on `PATH`.                                                                            |
| `version`    | string    | none             | The version an installed program reports: `pmcp project`, `pmcp project --check` and `pmcp doctor` run `<program> --version` and refuse when the output does not contain it as a whole token (`1.2.3` matches `tool v1.2.3`, not `1.2.30`). A script under `.agents/guards/` cannot take one. |
| `targets`    | list      | required         | Any `[hooks] targets` runtime. A runtime in `[hooks] targets` runs it in the hook bundle; otherwise Codex, Gemini and Antigravity use the shell adapter, and Claude, Grok and OpenCode are an error.                                                                                          |
| `timeout_ms` | integer   | `15000`          | 100 to 60000.                                                                                                                                                                                                                                                                                 |
| `on`         | string    | `"before_shell"` | `before_shell`, `after_edit`, `prompt`, `stop` or `session_start`.                                                                                                                                                                                                                            |
| `mode`       | string    | `"deny"`         | `deny`, `ask`, `warn`, `observe` or `off`, as for a built-in guard.                                                                                                                                                                                                                           |

What a refusal (`mode = "deny"`) does depends on the event and the runtime; pmcp
renders it as each runtime's hooks can take it, and where one cannot, the reason
goes nowhere:

| `on`            | Claude Code                          | Codex                                | Gemini, OpenCode      | Antigravity                        | Grok                                            |
| --------------- | ------------------------------------ | ------------------------------------ | --------------------- | ---------------------------------- | ----------------------------------------------- |
| `before_shell`  | refuses the call (`ask` asks)        | refuses the call                     | refuses the call      | refuses the call                   | refuses the call                                |
| `after_edit`    | the reason as feedback               | the reason as feedback               | the reason as context | nothing                            | the reason as context                           |
| `prompt`        | blocks the prompt, with the reason   | blocks the prompt, with the reason   | the reason as context | the reason as a message            | nothing                                         |
| `stop`          | keeps the turn going with the reason | keeps the turn going with the reason | nothing               | continues the turn with the reason | the reason as context, which continues the turn |
| `session_start` | the reason as context                | the reason as context                | the reason as context | the reason as a message            | the reason as context at its next tool call     |

With `mode = "warn"` the reason reaches every runtime as context, at that event
or, where the runtime takes none there, at the next event that carries context.
A session cannot be refused at its start, so on `session_start` the modes
`deny` and `ask` act as `warn`. `ask` asks only in Claude Code; elsewhere
`[hooks] ask_fallback` decides. A turn kept going by `stop` is not kept going
again by the stop that ends it.

### The guard contract, `pmcp.guard.v1`

The command gets one JSON object on stdin:

```json
{
  "protocol": "pmcp.guard.v1",
  "runtime": "claude",
  "event": "before_shell",
  "session": "<session id>",
  "command": "<the shell command, or empty>",
  "cwd": "<the session's directory>",
  "paths": ["<the edited paths, after_edit>"],
  "prompt": "<the prompt text, on prompt only>"
}
```

It runs in the project root with only `PATH` and `LANG`, and answers on stdout
with one JSON object and exit 0:

```json
{
  "decision": "deny",
  "reason": "why",
  "findings": [{ "path": "src/a.ts", "line": 3, "message": "what is wrong" }]
}
```

`decision` is `allow` or `deny`; `reason` and `findings` are optional, and
`protocol`, when echoed, must be `pmcp.guard.v1`. Each finding needs `message`
and may give `path` and `line` (a whole number from 1). Up to 20 findings are
added to a refusal's reason, one `path:line: message` line each, and findings
with `allow` reach the session as a note; either way the guard log records how
many there were. Any other reply, a nonzero exit, or running past `timeout_ms`
is a failed guard, which refuses. A guard written for the earlier contract, which
had no `protocol`, `session`, `prompt` or `findings`, keeps working unchanged.

`mode` means what it does for a built-in guard: the script runs and its refusal
is a deny, an ask, a note in the session's context (`warn`), or only a log line
(`observe`); `off` does not run it. The guard log records the script's own
verdict as `raw` in every mode. Only the hook bundle applies a mode: a runtime
the shell adapter serves (Codex, Gemini or Antigravity outside `[hooks]
targets`) can only refuse, so a mode other than `deny` there is a configuration
error naming the guard, the mode and the runtime. The same holds for `on` other
than `before_shell` or `after_edit` and for an installed program with `version`:
the shell adapter runs neither, and keeps the earlier contract below.

A command that needs to end a session's turn with a check of its own (tests, a
linter, a generated-file check) is a custom guard with `on = "stop"` and
`mode = "warn"`.

## `[[hooks.guards.external]]`

A checker the project already has (a document linter, a size or schema check)
judges each file an agent edits whose path a glob matches, and its own JSON
answer becomes the guard's verdict. Unlike a custom guard it needs no adapter
script and speaks no pmcp protocol: pmcp passes the path (and, with `stdin`,
the new text) and reads the checker's exit code and `items`. It runs in the hook
bundle for every `[hooks] targets` runtime.

| Key          | Type      | Default     | Meaning                                                                                                                                      |
| ------------ | --------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`       | string    | required    | `^[a-z0-9][a-z0-9-]*$`, unique among external guards; the guard id is `external.<name>`.                                                     |
| `paths`      | glob list | required    | Project-relative globs (`*` within a segment, `**` across segments); an edited file that matches one is checked. Other edits do not run it.  |
| `command`    | argv list | required    | The checker. Each `{path}` is replaced by the edited file's project-relative path; with no `{path}`, the path is added as the last argument. |
| `timeout_ms` | integer   | `15000`     | 100 to 60000, for all the files of one edit together.                                                                                        |
| `mode`       | string    | `"observe"` | `deny`, `warn`, `observe` or `off`. A new external guard starts in `observe`; move it to `deny` once its hits are measured.                  |
| `stdin`      | boolean   | `false`     | Send the file's new text on stdin, so the edit is checked before it is written (see below).                                                  |
| `on_error`   | string    | `"allow"`   | What a checker that cannot answer means in `deny` mode: `allow` lets the edit through with a log line, `deny` refuses it.                    |

When it runs. With `stdin = true`, before the write, when the runtime's payload
says what the edit writes: the whole new text, or replacements pmcp applies to
the file as it stands (Claude Code's `Write`, `Edit` and `MultiEdit`). A `deny`
then refuses the edit before anything is written. When the payload cannot say
(another runtime's patch, a replacement whose old text is not in the file), the
check runs after the write instead, with the file's text from disk on stdin, and
a `deny` reaches the agent as feedback on the edit. Without `stdin`, it always
runs after the write and the checker reads the file itself.

The command runs in the project root with only `PATH`, `HOME` and `LANG`, once
per matched file. Exit 0 passes. Exit 1 is a finding, and stdout must then be a
JSON object with a non-empty `items` array: each item a string, or an object with
`message` and optionally `path`, `line` and `rule`, shown as
`path:line: rule: message`, up to 20 lines. Anything else (exit 2 or another
code, exit 1 without such JSON, a checker that cannot start or runs past
`timeout_ms`) is a checker error: logged at warn, said to a `warn` session once
per session, and in `deny` mode refused only with `on_error = "deny"`.

`deny` refuses a finding, `warn` gives it to the agent as context, and `observe`
logs it for `pmcp hooks report`. The numbers a size checker judges can live in
[`[budgets]`](project-configuration.md#budgets), so a project keeps one place for
them:

```toml
[budgets]
"**/AGENTS.md" = { bytes = 4096 }

[[hooks.guards.external]]
name = "doc-budget"
paths = ["**/AGENTS.md", ".agents/rules/*.md"]
command = ["node_modules/.bin/doc-check", "--stdin-path", "{path}", "--json"]
stdin = true
mode = "warn"
```

## `[hooks.report]`

Read by [`pmcp hooks report`](commands.md#hooks) alone; it changes nothing in the
hooks.

| Key                | Type | Default | Meaning                                                                           |
| ------------------ | ---- | ------- | --------------------------------------------------------------------------------- |
| `exclude_sessions` | list | `[]`    | Regexes; guard log lines of a session id matching one are left out of the report. |

## `[hooks.test]`

| Key        | Type | Default | Meaning                                                                                       |
| ---------- | ---- | ------- | --------------------------------------------------------------------------------------------- |
| `fixtures` | path | none    | The cases `pmcp project --check --smoke` runs; relative to the directory holding `pmcp.toml`. |

A fixtures file is JSON: `{cases, failure?}`. Each case is
`{name, guard, command, cwd?, expect}`, where `guard` is the guard the case is
about (`shell.heredoc`, `custom.<name>`), `cwd = "linked-worktree"` runs it from a
scratch repository with a branch checked out in a linked worktree, and `expect`
is `allow`, `deny` or `ask` for every runtime, or a table of runtime to one of
them (a runtime left out does not run the case). `failure`, when present, must
equal the projected `[hooks.failure]` (`{timeoutMs, retry, pass}`).

`pmcp hooks test --fixtures <file>` and `pmcp project --check --smoke` run each
case through the projected `.agents/pmcp-hooks/hook.mjs`, once per `[hooks]
targets` runtime that answers a shell call, with that runtime's own payload. The
command is classified by the guards, never run; state goes to a throwaway
`XDG_STATE_HOME`, and `GIT_*` variables are removed, so a run from inside a git
hook does not look at the repository being committed. Findings:

- a decision that differs from `expect`, or a hook that fails or times out;
- coverage: every guard that can refuse (`deny`, `ask` or `graded`, including
  custom guards on `before_shell`) needs, per runtime, one case it refuses and
  one it lets through;
- `[hooks.failure]` differing from the fixtures' `failure`;
- a target whose native hook entry is missing, and a run in which no case ran.

`hooks test --fixtures` and `project --check --smoke` exit 0 with no finding and 4
otherwise, as for drift.

## `[hooks.failure]`

What a guard that fails to evaluate means for the call: it threw, or it ran past
`timeout_ms`. A guard's own deny is a verdict and is never affected. Without the
table a failed guard refuses the call (a bookkeeping guard such as the session
registry lets it through), as it always has.

| Key          | Type    | Default | Meaning                                                                                                                                                                                                                                                           |
| ------------ | ------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `timeout_ms` | integer | `2000`  | Longest one try of a guard may take (100 to 60000). The projected runtime timeout covers every try.                                                                                                                                                               |
| `retry`      | integer | `1`     | Further tries before the failure counts (0 to 3).                                                                                                                                                                                                                 |
| `pass`       | list    | `[]`    | What still goes through after the last try, with a warning: `read` (read tools) and `edit-own-worktree` (edits whose every path is inside the session's linked worktree, never the shared main checkout). Everything else, every shell call included, is refused. |

```toml
[hooks.failure]
timeout_ms = 2000
retry = 1
pass = ["read", "edit-own-worktree"]
```

The same applies when the hook as a whole fails (it cannot load its policy, read the
session store or evaluate): the call is judged by its tool kind alone. A policy that
no longer matches pmcp.lock is still refused, table or not. The runtime timeout pmcp
projects covers every try plus the hook's startup, so the runtime never stops the hook
before the table decides.

A `hook-body.mjs` that cannot load at all (missing, empty, cut short or throwing) leaves `hook.mjs` with no guards, so it judges the tool call itself, from `failureCalls` in `policy.json` (where each runtime keeps the tool, command and paths of a call, written by `pmcp project`) and `[hooks.failure]`. Always let through is the repair: a shell call that is exactly `pmcp project` or `pmcp project --check` (also as `npx @modootoday/pmcp project` or by a path to the installed `pmcp`; the unscoped package of that name on npm is another program and does not pass), nothing chained. `pass = ["read"]` lets the read tools through, and `edit-own-worktree` an edit whose every path is inside the linked worktree whose bundle this is, with one line of warning on stderr; even then an edit is refused of the bundle files and their directory, `pmcp.lock`, `pmcp.toml` (it holds `[hooks.failure]`), anything under `node_modules` or `.git`, and any file named `pmcp` (what the repair would run), as written and with symlinks followed. A call is judged by the descriptor of its own runtime first and then by the others, so a call a runtime makes through another one's projection still finds the repair. Everything else is refused with exit 2 and a line that names the cause and says to run `pmcp project`; other events pass so a session can still start. With no `[hooks.failure]` table nothing but the repair passes. `policy.json` is read here without the hash check the body makes, which is one more reason the bundle files are ones a session may not write. If `hook.mjs` itself or `policy.json` cannot be read, only the operator can repair it, outside the session; so can they for a `policy.json` projected before `failureCalls` existed, which lets nothing through, the repair included, until `pmcp project` is run outside the session. A session cannot do that damage itself. The guard protects `hook-body.mjs`, `hook.mjs`, `policy.json` and `pmcp.lock` of the checkout the session works in and of the main checkout, and decides by what a call can touch, not by how it is spelled. Refused: a Write or Edit of one of them; a shell redirect into one, from a plain command or a group, subshell or loop; a program that is not a reader given a path that resolves to one (symlinks followed) or to `.agents/pmcp-hooks`, or given a glob that matches one (for a recursive command, also a glob that matches a directory above them, as `rm -rf .ag*` does); a recursive command given a directory that holds them (`rm -rf .`); `cp`, `mv`, `install` and `rsync` whose target is one, directly or by the name of a source copied into a directory; `mv` of a directory above them (`mv .agents x`) and a copy of a tree that holds them over such a directory (`cp -rT`, `rsync -a src/ .agents/`, `rsync --delete`); `ln` to a directory above them; `sed -i`, `find -delete` and `find -exec` of a program that is not a reader on one; `xxd -r`, `tree -o`, `dd of=` and `zip -m` onto one; a git command that rewrites the tree (`checkout`, `restore`, `reset --hard`, `apply`, `am`, `stash`, `clean`, `rm`, `mv`, `switch`; not `reset` or `restore --staged`, which only move the index) naming one, or applying a patch whose text names one; a git command that names no path and so acts on a whole tree that holds them, as when `.agents/` is gitignored (`git clean -x` or `-X` without `-n` or a pathspec, judged from the directory it runs in after `-C` and `--work-tree`; `git stash -a` without a pathspec and `git checkout-index -f -a`, judged by the checkout), and `git checkout`, `restore`, `rm`, `clean -x` or `stash -a` given a pathspec with magic (`:/`, `:(top)`, `:!x`, `:^x`), judged by the checkout; `git clean` without `-x` and `git stash -u` never touch a gitignored bundle, and a bundle removed by any other means fails closed; an interpreter (`python`, `node`, `perl`, `ruby`, `php`, `awk`, `eval`) whose inline code or script file spells `pmcp.lock`, `pmcp-hooks` or `hook-body.mjs`; a shell run with `-c` is read the same way, and so is a shell script file that is run (`bash x.sh`, `sh x.sh`, `./x.sh`, `source x.sh`, `. x.sh`, up to three scripts deep), judged by the commands in it; a script for another language by what it spells; and a command the parser cannot read that spells one. Reading stays allowed (`cat`, `grep`, `diff`, `sed -n`, `perl -ne`, `cp` from one), and so do `git add`, `git diff`, `zip -r a.zip .` and pmcp itself: `pmcp`, `npx @modootoday/pmcp`, `bunx @modootoday/pmcp` and a path ending in `node_modules/.bin/pmcp`; a script elsewhere that is merely named `pmcp`, and the unscoped npm package of that name, are judged like any other program. With a [system tier](#security-boundaries) installed, the runtime settings and plugin files it lists are guarded the same way. Not covered: a program that builds a path at run time, a script that names no path of its own, a script file that is missing, larger than 256 KB or unreadable when the call is judged (a script the session writes and runs in the same command line is not there yet to be read), a program the script runs that is not a shell (judged only by its own command line), and a change by the operator or another tool outside a session.

Either way the call carries one line naming the guard and the cause, e.g.
`pmcp hooks: sessions.leases failed (timeout 2000 ms); refused`.

## Security boundaries

The guards come in two tiers. Which one a host has decides what they can stop.

**The project tier is a speed bump.** Every agent session runs as the same user as the
operator, and that user owns the bundle, `pmcp.toml`, `pmcp.lock` and the runtimes' settings.
The project hooks keep instructed agents and accidents away from the guards, and the bundle
guard refuses the tool calls that would change them, but a process of that user that does not
go through a hooked tool call (a program the session starts in the background, another tool, a
path built at run time or read from a variable) can still change any of them, or the
`.claude/settings.json` and `.codex/hooks.json` that register the hook. This is all a host
without a system tier has, and pmcp says so: `pmcp doctor` reports the system tier as absent.

**The system tier is root's.** `pmcp system install` writes the floor, the hook and the
runtimes' managed settings under `/etc`, owned by root and writable by no one else:

| File                                               | What it holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/etc/pmcp/policy.json`                            | The floor: the guards of `[system.guards]`, the paths below and the hook's environment, compiled as `[hooks.guards]` is.                                                                                                                                                                                                                                                                                                                                                                           |
| `/etc/pmcp/hook.mjs`                               | The hook, one self-contained file. It loads nothing from the project, `node_modules` or a user-writable cache.                                                                                                                                                                                                                                                                                                                                                                                     |
| `/etc/claude-code/managed-settings.d/50-pmcp.json` | `allowManagedHooksOnly`, the hook for every event with `onFailure = "block"` on the tool event, `permissions.disableBypassPermissionsMode = "disable"`, the allowed `enabledPlugins`, with `mcp_servers` set `allowManagedMcpServersOnly` and `allowedMcpServers`, with `known_marketplaces` set `strictKnownMarketplaces`, and an `env` that pins `PATH`, `HOME` and `SHELL=/bin/bash` and empties `BASH_ENV`, `ENV`, `CLAUDE_CODE_SHELL_PREFIX`, `LD_PRELOAD`, `LD_LIBRARY_PATH` and `LD_AUDIT`. |
| `/etc/codex/requirements.toml`                     | `allow_managed_hooks_only = true`, `[features] hooks = true` (without it Codex runs no hook at all), `[hooks] managed_dir = "/etc/pmcp"` and the same hooks, `onFailure = "block"` on the tool event, and with `mcp_servers` an `[mcp_servers."<name>".identity]` table per allowed server; Codex disables any other server. pmcp owns this file whole: an unknown key there stops Codex from starting, so only keys measured against Codex are written.                                           |
| `/etc/pmcp/manifest.json`                          | The sha256 of every file the install wrote, so the next install refuses to overwrite one it did not write and `pmcp doctor` notices a file changed since.                                                                                                                                                                                                                                                                                                                                          |

Each hook runs as `/usr/bin/env -i HOME=<home> LANG=C.UTF-8 LC_ALL=C.UTF-8 PATH=<path> TZ=UTC /usr/bin/node /etc/pmcp/hook.mjs <runtime> <event>`:
it starts with none of the session's variables, because any of them (`NODE_OPTIONS`, a preload,
`OPENSSL_CONF`) can make the root-owned Node load the user's code. `HOME` locates the protected
paths and the hook's own state, `PATH` is the one programs the guards start resolve from, and
the locale and time zone keep output and log times stable; nothing else is needed, since the
working directory and the session come in the payload. The hook resets its own environment to
the same list from `policy.json` before any guard runs, so `git` and every other program it
starts get it too. With managed-only hooks on, neither runtime runs the hooks of the project,
the user settings or a plugin that is not allowed; the system hook does the project's work
instead:

- **It reads the project policy as data.** In a checkout with a bundle it reads
  `.agents/pmcp-hooks/policy.json`, verified against `pmcp.lock` as the project hook does but
  without the per-user verdict cache, and merges it with the floor. For each guard the
  stricter mode wins (`deny` > `graded` > `ask` > `warn` > `observe` > `off`); a floor guard
  keeps the floor's options. The project adds guards, checks, custom and external guards and
  its session settings; it cannot lower or remove a floor guard. The runtimes, the emergency
  switch, the protected paths and where state and logs live come from the floor alone: the
  project's `stateDir`, `logFile` and `XDG_STATE_HOME` are ignored, and state goes under the
  floor's `HOME`. A project policy that is missing, edited or unverified leaves the floor alone
  in force; the session is told so in the context of its start and of each prompt, and nothing
  is blocked for it.
- **It guards what holds the guards.** Beyond the project bundle it refuses, as the bundle
  guard does, a tool call that writes `~/.claude.json`, `~/.claude/settings.json`,
  `~/.claude/settings.local.json`, `~/.codex/config.toml`, `~/.codex/hooks.json`, the
  project's `.mcp.json`, anything under `~/.claude/plugins`, or anything under `/etc/pmcp`,
  `/etc/claude-code` and `/etc/codex`. It also refuses `claude plugin`, `claude mcp`,
  `codex plugin` and `codex mcp`, and counts as writes into those paths a git command that is
  not a reader run in one (`git -C`, `--work-tree`, `--git-dir`, or a `clone` into one),
  `tar -x` and `unzip` extracting into one or into a directory above one (such as `~`).
- **The emergency switch is root's.** `emergency_off_file` counts only while the file and its
  directory are owned by root and writable by no one else; otherwise the hook ignores it and
  says so at session start.
- **It fails closed.** A floor that cannot be read or a hook that throws refuses the tool call
  (exit 2, and the runtime's `onFailure = "block"` covers a hook that does not start). Other
  events pass, since a refused Stop would keep a session from stopping.

What the system tier does not cover yet:

- Shell start-up files (`~/.bashrc`, `~/.profile` and the like) and Claude's
  `~/.claude/shell-snapshots`, which the agents' shells read and the agents' user can write.
- Writes into the plugin cache by a program the parser does not know, or by a path built at
  run time.
- The runtimes' own programs run outside a tool call, a modified or different client that
  ignores managed settings, and the agents' user changing files the guards do not list.

These wait on a decision about an OS sandbox for the agents, which the operator has not made
yet; pmcp does not try to close them with more patterns. Codex has no managed `env`, so its
hook command alone empties the session's variables. A hard boundary still needs the agents
under another user.

### `[system]`

The system tier's source is a `[system]` table, in the project `pmcp.toml` or in a file passed
with `--config` (such as one kept as `/etc/pmcp/pmcp.toml`). It reaches the host only through
`pmcp system render`, which prints the sha256 of each file and a digest of them all, and a root
`pmcp system install <dir> --expect <digest>`. Install shows its diff first and writes nothing
when the digest differs from the one passed, when a file it would replace is not one it wrote,
or when the `node` it names, or a directory above it, is not root's or is writable by group or
others. It stages every file beside its target, records the new manifest as
`manifest.next.json` before the first rename and writes `manifest.json` last, so an install
stopped part way is finished by the next one.

| Key                    | Type    | Default                          | Meaning                                                                                                                                            |
| ---------------------- | ------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `home`                 | path    | required                         | The agents' user's home: the protected paths and the hook's state are under it, and the managed `env` and the hook pin `HOME` to it.               |
| `targets`              | list    | `["claude", "codex"]`            | Runtimes that get managed settings. Only `claude` and `codex` have a system tier.                                                                  |
| `path`                 | string  | `/usr/local/sbin:...:/sbin:/bin` | The `PATH` Claude's managed `env` and the hook pin; absolute directories only.                                                                     |
| `node`                 | path    | `/usr/bin/node`                  | The Node that runs the hook. Install refuses one that root does not own.                                                                           |
| `timeout_sec`          | integer | `30`                             | Claude's timeout for each hook.                                                                                                                    |
| `enabled_plugins`      | list    | `[]`                             | The Claude plugins allowed under managed-only mode, as `name@marketplace`.                                                                         |
| `known_marketplaces`   | list    | none                             | Claude's `strictKnownMarketplaces`: tables with a `source` and its string fields, such as `{ source = "github", repo = "owner/name" }`.            |
| `emergency_off_file`   | path    | none                             | An absolute path; while the file exists every guard passes. It counts only when the file and its directory are root's and writable by no one else. |
| `[system.mcp_servers]` | table   | none                             | The MCP servers allowed, one `[system.mcp_servers.<name>]` each with exactly one of `command` or `url`, which Codex matches the server by.         |
| `[system.guards]`      | table   | none                             | The floor's guards, written as under `[hooks.guards.<group>.<name>]`. `custom` and `external` stay in the project.                                 |

Paths and `path` may hold only letters, digits and `. _ / : + -`, since they are written into a
shell command.

```toml
[system]
home = "/srv/agent"
enabled_plugins = ["fleet@tools"]

[system.mcp_servers.docs]
url = "https://mcp.example.com/docs"

[system.guards.git.stage_all]
mode = "deny"

[system.guards.shell.in_place_edit]
mode = "deny"
```

`pmcp doctor` reports the system tier as `ok` only when `hook.mjs` and `policy.json` match the
manifest, no install is left half done, each managed file holds managed-only hooks and a hook
with `onFailure = "block"` (and Codex `[features] hooks = true`), the `node` is root's, and every
file and directory is root's with no group or other write. Its features table then shows the
mode each guard has with the floor merged in, and whether the system or the project tier set it.

### The project hook entries

- **A hook that cannot start fails closed on tool calls.** Claude Code reads exit 1 as a
  pass, so the Claude entry for the tool event is `node ".../hook.mjs" claude before_tool || exit 2`,
  and the Codex one runs the hook without `exec` and ends with `|| exit 2`: a missing
  `hook.mjs` or a crash of Node itself refuses the call. Other events keep Node's exit code,
  since a refused Stop would keep a session from stopping. Gemini, Antigravity, Grok and
  OpenCode keep their entries as they were. The Codex, Gemini, Antigravity and Grok entries
  walk up to the first directory that holds `.agents/pmcp-hooks/hook.mjs`, passing by a nested
  `pmcp.toml` without one, so a package with its own `pmcp.toml` is judged by the bundle above
  it. A directory on the way whose `pmcp.lock` lists `hook.mjs` while the file is gone stops
  the walk: the Codex tool call is refused (exit 2), and other entries skip. With no bundle up
  the tree the hook is skipped, as before. The hook reads `policy.json` against `pmcp.lock`
  and never needs `pmcp.toml` at run time.

## `[hooks.checks.after_edit]` and `[hooks.checks.on_stop]`

Checks report through context and never block; a check that cannot run is
logged and stays quiet.

| Table                       | Key                | Type      | Default     | Meaning                                                                                                           |
| --------------------------- | ------------------ | --------- | ----------- | ----------------------------------------------------------------------------------------------------------------- |
| `[hooks.checks.after_edit]` | `validator_glob`   | glob      | required    | Validator scripts inside the project; after an edit, only the validators whose directory owns an edited path run. |
|                             | `command`          | argv list | required    | Must contain `{validator}`, replaced by the validator's path. Runs directly, never through a shell.               |
|                             | `debounce_seconds` | number    | `60`        | One run per validator per window.                                                                                 |
|                             | `report`           | string    | `"context"` | The only value.                                                                                                   |
| `[hooks.checks.on_stop]`    | `project_check`    | boolean   | `true`      | After a turn that edited files, run `pmcp project --check` and report drift.                                      |
|                             | `report`           | string    | `"context"` | The only value.                                                                                                   |

The stop check runs the checkout's own pmcp (`node_modules`), else the CLI that
last projected this checkout on this machine (recorded in the state directory
as `projector.json`), and only at the version `pmcp.lock` records. A pmcp on
`PATH` is never used. When none matches, the session hears
`projecting pmcp not available` once instead of a drift report.

## Native hook entries pmcp does not own

Hook entries a project or a tool wrote itself run beside pmcp's, and a broken one
fails every call it matches. `pmcp project --check` (exit 4) and `pmcp doctor`
check each such entry in `.claude/settings.json`, `.claude/settings.local.json`,
`.codex/hooks.json`, and the `hooks/hooks.json` (or the manifest's `hooks` path)
of each plugin whose `.claude-plugin/plugin.json` is tracked by git. Entries that
run `.agents/pmcp-hooks/` are pmcp's and are not checked here.

The command's first simple command is read, never run. A leading `NAME=value`
is skipped; `$CLAUDE_PROJECT_DIR` is the project root, `${CLAUDE_PLUGIN_ROOT}` the
plugin's directory (an error outside a plugin), and `~` and `$HOME` the home
directory. A program run directly must be an existing file that is executable
and starts with `#!`; a script given to an interpreter (`node`, `bun`, `deno`,
`tsx`, `python`, `python3`, `bash`, `sh`, `zsh`, `dash`, `ruby`, `perl`) must
exist. A bare program name found on `PATH`, inline code (`node -e`) and a path
built from another variable are not checked.

## Runtime support

From the measured capability files in `docs/hooks/capabilities/` (Claude Code
2.1.303, Codex 0.163.0, including live sessions). `pmcp doctor` prints the same
table for your project, with Codex trust.

| Feature                                                                                        | Claude Code                | Codex                                    |
| ---------------------------------------------------------------------------------------------- | -------------------------- | ---------------------------------------- |
| sessions registry, pause, leases, broadcast                                                    | measured                   | measured                                 |
| `[sessions.roles.<name>]`                                                                      | works; not live-measured   | unsupported: Codex sends no `agent_type` |
| `[git.shared_checkout]`, `[git.worktrees.sync]`, `[git.mainline.deliver]`                      | measured                   | measured                                 |
| heredoc, compose_teardown, push_without_verify, forced_branch_move, gate_bypass_env, stage_all | measured                   | measured                                 |
| in_place_edit, stdin_interpreter, secret_exfiltration (ask)                                    | ask not measured           | ask lowered by `ask_fallback`            |
| host_approval, operator_verbs, discard_work                                                    | works; not live-measured   | works; not live-measured                 |
| `[hooks.checks.after_edit]`                                                                    | measured                   | measured                                 |
| `[hooks.checks.on_stop]`                                                                       | measured, in the same turn | at the next prompt                       |
| `[[hooks.guards.custom]]`                                                                      | not measured               | not measured                             |
| `[ui.claude]`                                                                                  | Claude only                | not applicable                           |

Codex limits that shape the projection:

- Codex has no ask. An ask becomes `ask_fallback` (`deny` by default).
- Codex sends no `agent_type`, so roles cannot apply there.
- Codex rejects context on Stop, so Stop notices are delivered at the next
  prompt.
- Codex clamps a SessionEnd hook to 3 s; pmcp projects at most 3 s for it.
- Codex has no Notification event.
- Codex's own command filter rejects a fully quoted executable before any hook
  runs; use the ordinary unquoted form.

Gemini CLI 0.63.0, Antigravity (`agy`) 1.4.2, Grok 1.0.62 and OpenCode 1.18.33
are opt-in `[hooks] targets`. The pmcp bundle ran live on each in the same
thirteen scenarios as Claude Code and Codex, judged from each runtime's own
transcript; the `live` block of each capability file names the runs. A context
a runtime does not deliver at an event is held and delivered at the next event
that does, and that was measured live too. On OpenCode, prompt context goes
into the system prompt, which OpenCode does not store, so its delivery is shown
by a probe rather than by the prompt scenario. agy runs prompt policies on
every turn: its counter resets per turn.

| Feature                                     | Gemini                       | Antigravity                   | Grok                         | OpenCode                     |
| ------------------------------------------- | ---------------------------- | ----------------------------- | ---------------------------- | ---------------------------- |
| refusing a tool call (guards, pause, git)   | measured deny                | measured deny                 | measured deny                | measured (thrown error)      |
| context (broadcast, warnings)               | start, prompt, after tool    | first model call, Stop        | tool events, Stop            | start, prompt, after tool    |
| `[sessions.registry]`                       | every event                  | tool events, first call, Stop | every event                  | every event                  |
| `[sessions.roles.<name>]`                   | unsupported: no `agent_type` | unsupported: no `agent_type`  | unsupported: no `agent_type` | unsupported: no `agent_type` |
| ask (in_place_edit, stdin_interpreter, ...) | lowered by `ask_fallback`    | lowered by `ask_fallback`     | lowered by `ask_fallback`    | lowered by `ask_fallback`    |
| `[hooks.checks.on_stop]`                    | at the next delivering event | Stop continues once           | in the same turn             | at the next prompt           |
| `[[hooks.guards.custom]]`                   | not measured                 | not measured                  | not measured                 | not measured                 |

Where each runtime's projection goes, and what it needs:

- Gemini: `.gemini/settings.json` `hooks`, timeouts in milliseconds. Gemini
  ignores project settings in a folder the user has not trusted, and records
  each new hook in `~/.gemini/trusted_hooks.json`; `pmcp doctor` reads both
  and reports them, and never writes them. Trusting the folder is the user's
  step in an interactive `gemini` session.
- Antigravity: one named set `pmcp` in `.agents/hooks.json`, beside the shell
  adapter's `pmcp-shell`. agy denies a tool call whose hook names no decision,
  so pmcp always writes one. agy has no session or prompt event: the first
  model call of a conversation is the session start, the first of a later
  turn the prompt. Whether that counter resets for a later prompt in an
  interactive session is not measured. No trust step.
- Grok: grok also runs `.claude/settings.json` hooks, so with `claude` in
  `[hooks] targets` pmcp writes only the Claude file and the hook recognises a
  grok call by its payload; with Grok alone it writes `.grok/hooks/pmcp.json`.
  Never both, or every check would run twice. Project hooks run only after
  the user runs `/hooks-trust`; `pmcp doctor` reads
  `~/.grok/trusted_folders.toml` without writing it.
- OpenCode: there are no shell hooks, so pmcp writes `.opencode/plugins/pmcp.js`,
  a small plugin pinned in `pmcp.lock` that passes each call to the hook. A
  refusal is thrown as an error; Stop (`session.idle`) only updates the
  registry. No trust step.

`auth = "pmcp"` MCP servers project through `pmcp project exec-mcp` for every
runtime above.

## Deprecated shell guards

Deprecated: `[[hooks.shell]]` and `[[hooks.edit]]` still work, and `pmcp project`
warns. Declare `[[hooks.guards.custom]]` instead, with `on = "before_shell"` or
`on = "after_edit"`, and list its runtimes in `[hooks] targets`: every runtime
now has a hook bundle adapter, and this separate shell adapter will be removed
in a later major release.

Declare a project-owned guard explicitly to project it into Codex, Gemini or
Antigravity's native hooks. Without a declaration, pmcp generates no hooks.

```toml
[[hooks.shell]]
name = "shell-command-policy"
command = ["node", ".agents/guards/shell-command-policy.mjs"]
targets = ["codex", "gemini", "antigravity"]
timeout_ms = 15000
```

The guard script must exist under .agents/guards/ and cannot resolve outside
that directory. It receives one JSON object on stdin containing runtime,
event=before_shell, command and cwd. It returns a JSON object with
decision=allow or decision=deny and an optional reason. Malformed responses,
nonzero exits and timeouts deny the shell call. The guard receives PATH and
LANG rather than the native CLI's credential environment. Non-shell tools are
outside this contract.

Run pmcp project to write lock-owned adapter and policy artifacts under
.agents/pmcp-hooks/, plus the native entries in .codex/hooks.json,
.gemini/settings.json and .agents/hooks.json. Peer entries are retained.
Edited owned hook entries refuse projection for review. Removing a declaration
removes its generated entries and artifacts while preserving peer settings.
Writes retain private backups; pmcp project --check only reports drift.

Guard, policy and adapter fingerprints bind the generated command. Changing
guard code requires reprojection and native Codex hook review. Generated files
contain no trust bypass. Grok can load Claude project hooks, so this first scope
does not generate a second Grok guard. Hooks do not force pmcp catalog use,
inject reminders or replace the runtime's execution sandbox.

## Deprecated edit guards

Codex edit guards run after apply_patch through native PostToolUse hooks:

```toml
[[hooks.edit]]
name = "edit-policy"
command = ["node", ".agents/guards/edit-policy.mjs"]
targets = ["codex"]
timeout_ms = 15000
```

The guard receives runtime=codex, event=after_edit, the patch in command and cwd.
It returns the same allow/deny response as a shell guard. A denial becomes
native blocking feedback with the reason; the completed file edit remains on disk
for correction. Other tools do not invoke this guard. Edit targets currently
support Codex only, and names must be unique across shell and edit declarations.

Run pmcp project after declaring or changing the guard, then review and trust
the generated native definition in /hooks. Peer entries and shell guards are
preserved. Fingerprints and failure handling follow the shell-guard contract.
See the [native hooks documentation](https://learn.chatgpt.com/docs/hooks).
