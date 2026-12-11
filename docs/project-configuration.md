# pmcp.toml reference

[Back to the overview](../README.md)

Every table `pmcp.toml` accepts, with its keys and defaults. Task guides cover the larger
parts: [Hooks](hooks.md), [Run several agents](sessions.md), [Git workflow](git-workflow.md),
[Browser and desktop](browser-and-desktop.md) and [Library skills](library-skills.md).

## Project config

A `pmcp.toml` at or above the working directory sets the catalog once, so a
host entry needs no flags and works from any package in the repository:

```toml
[catalog]
workspaces = [".", "packages/*"]
packages = ["docs"]
marketplaces = ["vendor/marketplace"]
```

Paths resolve against the file's directory. Keys are `roots`, `scopes`,
`workspaces`, `packages` and `marketplaces`, each a list mirroring the flag of
the same meaning, and `builtin` (boolean, default on) for the bundled free
marketplace; an unknown key is an error. An entry in `marketplaces` may also be
an array of alternative paths in preference order (for example
`[["packages/marketplace-family/public", "packages/marketplace"]]`); the first
alternative containing a `marketplace.json` is read and the rest are skipped. A flag replaces the file's list
of its kind. `--config <file>` names another file and `--no-config` ignores it.
The nearest `pmcp.toml` is found by walking up from the working directory,
stopping at the directory that holds `.git`.

`[catalog.validation]` makes `pmcp validate` stricter than the Agent Skills
specification. Without it, only the specification is checked.

```toml
[catalog.validation]
profile = "catalog-v1"        # or "library"
deny_list = "private-terms.txt"
tiers = ["open", "free", "paid", "internal"]
```

| Key         | Type   | Default                                | Meaning                                                                                                                                                                                                                                                                                                      |
| ----------- | ------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `profile`   | string | none                                   | `catalog-v1`: general marketplace catalog rules (strict metadata, name equal to the directory, tier inheritance, ASCII descriptions, approval for scripts, locales); the marketplace's tier applies, else the skill's own `metadata.tier`, else `open`. `library`: the manual library skill metadata schema. |
| `deny_list` | path   | none                                   | A file of terms, one per line (`#` starts a comment), that no file of a skill may contain, compared without case. Relative to `pmcp.toml`. A finding names the list line, never the term. A missing file is an error.                                                                                        |
| `tiers`     | list   | `["open", "free", "paid", "internal"]` | The tier names this catalog uses, lowest first, in kebab case. `catalog-v1` reports a tier outside the list as `tier.unknown`; its tier-specific rules know only the four default names. The metadata schema itself takes any kebab-case name.                                                               |

Both apply to named skill directories and, with no directory named, to every
skill the catalog reaches.

## Table index

Every table pmcp reads, and where it is described. An unknown key inside one
of these tables is an error unless noted; an unknown top-level table is
ignored.

| Table                                                                                                                                                                                        | Section                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `[catalog]`, `[catalog.validation]`                                                                                                                                                          | [Project config](#project-config)                                       |
| `[embedding]`, `[embedding.encoder]`                                                                                                                                                         | [Embedding models](embeddings.md)                                       |
| `[marketplaces.<name>]`                                                                                                                                                                      | [Marketplaces](#marketplaces)                                           |
| `[targets]`, `[skills.<name>]`, `[agents.<name>.<tool>]`, `[rules.packages]`, `[rules.sources.<name>]`                                                                                       | [Native files for each agent tool](#native-files-for-each-agent-tool)   |
| `[mcp.<alias>]`                                                                                                                                                                              | [Unified project MCP configuration](#unified-project-mcp-configuration) |
| `[hooks]`, `[hooks.guards.*]`, `[[hooks.guards.custom]]`, `[[hooks.guards.external]]`, `[hooks.checks.*]`, `[hooks.failure]`, `[hooks.report]`, `[hooks.test]`                               | [Hooks](hooks.md)                                                       |
| `[budget]`                                                                                                                                                                                   | [Budget](#budget)                                                       |
| `[budgets]`                                                                                                                                                                                  | [Budgets](#budgets)                                                     |
| `[[owners]]`                                                                                                                                                                                 | [Owners](#owners)                                                       |
| `[[hooks.shell]]`, `[[hooks.edit]]`                                                                                                                                                          | [Deprecated shell guards](hooks.md#deprecated-shell-guards)             |
| `[sessions]`, `[sessions.registry]`, `[sessions.pause]`, `[sessions.broadcast]`, `[sessions.mailbox]`, `[sessions.leases.<name>]`, `[sessions.roles.<name>]`, `[sessions.operator]`          | [Sessions](#sessions)                                                   |
| `[git]`, `[git.shared_checkout]`, `[git.worktrees]`, `[git.worktrees.sync]`, `[git.mainline]`, `[git.mainline.gate]`, `[git.mainline.deliver]`, `[git.mainline.sync]`, `[git.submodules]`    | [Git workflow](git-workflow.md)                                         |
| `[logging]`, `[logging.components]`                                                                                                                                                          | [Logging](#logging)                                                     |
| `[permissions.claude]`                                                                                                                                                                       | [Claude permission rules](#claude-permission-rules)                     |
| `[ui.claude]`                                                                                                                                                                                | [Claude session panes](#claude-session-panes)                           |
| `[tui]`, `[mailbox]`                                                                                                                                                                         | [Terminal workspace](terminal-workspace.md)                             |
| `[host]`, `[[host.sessions]]`, `[[host.answers]]`, `[host.browser]`, `[host.desktop]`, `[[host.desktop.launch]]`                                                                             | [Sessions pmcp-pty hosts](#sessions-pmcp-pty-hosts)                     |
| `[host.lease]`, `[host.lease.lanes]`, `[host.lease.weights]`, `[[host.lease.commands]]`, `[host.lease.profiles.<name>]`, `[host.lease.io]`, `[host.lease.io.weights]`, `[host.lease.io.max]` | [Host lease](#host-lease)                                               |
| `[harness]`                                                                                                                                                                                  | [Terminal harness](terminal-harness.md#create-a-group-and-its-sessions) |

## Marketplaces

`[marketplaces.<name>]` declares a plugin marketplace once for catalog search
and for each agent tool:

```toml
[marketplaces.team]
source = { path = "packages/marketplace" }   # or { github = "owner/repo", ref = "main" } or { builtin = true }
catalog = true                               # searchable, like [catalog] marketplaces
[marketplaces.team.plugins]
review = { targets = ["claude", "codex"] }
```

`pmcp project` writes `extraKnownMarketplaces` and `enabledPlugins` in
`.claude/settings.json`, and `[marketplaces.<name>]` and
`[plugins."<plugin>@<name>"]` in the pmcp block of `.codex/config.toml`. Local
sources are written as absolute paths. Codex reads the project file only in a
trusted project and installs plugins into user state, so `pmcp doctor` prints
`codex plugin add <plugin>@<name>` for each declared plugin Codex has not
installed and reports enabled plugins the file does not declare.
`[catalog] marketplaces` remains an alias.

A marketplace name and each plugin name match `^[a-z0-9][a-z0-9-]*$`. `source`
is required and holds exactly one of `path` (resolved against the toml
directory), `github` (`owner/repo`, with an optional `ref`) or `builtin = true`.
`catalog = true` needs a path or builtin source. Each plugin's `targets` is
required and lists `claude` and/or `codex`. Without the table no marketplace is
declared.

## Native files for each agent tool

`pmcp project` writes what Claude Code, Codex, Gemini CLI, Grok Build and
Antigravity read natively, from cross-tool sources under `.agents/`
(`skills/<name>/SKILL.md`, `agents/<name>/agent.md`, `rules/*.md`) and the rest
of `pmcp.toml`:

OpenCode additionally supports project MCP and direct skill discovery, as
described in [OpenCode project support](#opencode-project-support).

```toml
[targets]
tools = ["claude", "codex", "gemini", "grok", "antigravity"]

[skills.deploy]
invocation = "user" # the person starts it; the model is not offered it

[agents.reviewer.claude]
tools = "Read, Grep" # fields one tool reads stay out of agent.md

[rules]
root = "AGENTS.md"

[mcp.skills]
command = "node"
args = ["${PROJECT_ROOT}/node_modules/@modootoday/pmcp/dist/cli.js", "serve"]
```

```sh
pmcp project              # write
pmcp project --check      # exit 4 on drift, stale or undeclared outputs
pmcp project add <name>   # copy a catalog skill or agent into .agents/
pmcp project remove <name>
pmcp doctor               # ask each installed tool what it loads
```

| Table                    | Keys                                                                                                                                                                                                                                                                                           |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[targets]`              | `tools`: list of `claude`, `codex`, `gemini`, `grok`, `antigravity`, `opencode`. Missing means nothing is projected.                                                                                                                                                                           |
| `[skills.<name>]`        | `invocation`: `"any"` (default) or `"user"`.                                                                                                                                                                                                                                                   |
| `[agents.<name>.<tool>]` | Any keys, merged over the agent's frontmatter; Claude keeps `name`, `description`, `tools`, `model`, `effort`, Gemini keeps `name`, `description`. Codex keeps every key: see below.                                                                                                           |
| `[rules.packages]`       | `file` (required): the file name each package keeps its rules in; every tracked `<package>/<file>` is linked as `.claude/rules/<dir>/<name>.md`. `dir` (default `"pkg"`, not `"pmcp"`). `strip` (default `[]`): leading path segments dropped when deriving `<name>`. Written only for Claude. |
| `[rules.sources.<name>]` | `path` (required, inside the project) and `section` (required): a document whose numbered rules a file in `.agents/rules` inlines with its `inline:` frontmatter key. See below.                                                                                                               |

A rule in `.agents/rules` can carry the text of numbered rules kept in another
document, so a session reads them without opening that document. Declare the
document once, then name the numbers in the rule file's frontmatter:

```toml
[rules.sources."canon:common"]
path = "docs/canon.md"   # inside the project
section = "Rule"         # the heading whose ordered list numbers the rules
```

```markdown
---
globs: ["src/**"]
inline: ["canon:common#8-11", "canon:common#21"]
---
```

The source name is any string without `#`. A rule is a top-level ordered-list
item `N.` under the named heading, through its subheadings, up to the next
heading of the same or a higher level; it keeps its indented and blank lines.
Each cited range is appended verbatim to the projected file under a heading that
names the source. An undeclared source, a missing heading or a missing number
stops `pmcp project`, and an edit of the source makes `pmcp project --check`
report the projected file as drift until the next run.

Rules go to `.claude/rules/<dir>/`, never the top level, because Grok Build
loads top-level `.claude/rules/*.md` in every session regardless of `paths:`.
Grok Build reads `.agents/skills` itself in a trusted folder, so pmcp writes no
skill links for it; a skill placed by hand under `.grok/skills` would shadow the
`.agents/skills` one of the same name, and `pmcp project --check` reports it as
undeclared.

Each agent becomes `.codex/agents/<codex name>.toml` for Codex, where the Codex
name is the agent's name with `-` turned into `_` (Codex refuses a hyphen where it
uses agent names), or `[agents.<name>.codex] name`, which must be lowercase
letters, digits and underscores. Two agents with the same Codex name are an error
naming both. `description` comes from the frontmatter unless the table sets it,
`developer_instructions` is always the agent's body (setting it in the table is an
error), and every other key in `[agents.<name>.codex]` is written as it is, plain
values first and then tables:

```toml
[agents.test-planner.codex]
name = "browser_test_planner"
sandbox_mode = "read-only"

[agents.test-planner.codex.mcp_servers.browser]
command = "npx"
args = ["@playwright/mcp"]
enabled_tools = ["browser_navigate", "browser_snapshot"]
```

A server that names `${PROJECT_ROOT}` is launched through `sh`, which finds
`pmcp.toml` at spawn time, so the generated files hold no machine's path.
`pmcp.lock` records what was written; a file pmcp did not write is never
overwritten. `doctor` calls no model: it reads `claude mcp list`,
`codex mcp list`, `gemini skills list`, `gemini mcp list` and
`grok inspect --json`, and skips a tool that is not installed.

## Sessions pmcp-pty hosts

`[host]` names the sessions pmcp-pty runs for this project and the few dialog
answers you allow it to give. `pmcp project` writes them to
`.agents/pmcp-pty/host.json` (the sessions) and `.agents/pmcp-pty/policy.json`
(answers, `mcp_write`, roots), pinned in `pmcp.lock` like every output, and
`pmcp doctor` reports whether they match. pmcp.toml is writable by agents, so
neither file takes effect by being projected: pmcp-pty loads only a copy you
approved. Running the host (`pmcp harness host up`) needs Linux with a
user systemd manager; on macOS it refuses, and `pmcp tui` or a harness group is
the way to run sessions there.

```toml
[host]
roots = ["."]        # every session cwd must be under one of these
mcp_write = false    # pty_turn and pty_lease over pmcp harness mcp
memory_max = "4G"    # MemoryMax of the host's systemd scope and printed unit (default 4G)

[[host.sessions]]
name = "lead"            # lowercase, digits and -; unique
runtime = "claude"       # claude, codex, gemini, agy, grok or opencode
cwd = "."                # inside the project
argv = ["claude"]        # default: the runtime's name
labels = { task = "review" }
restart = "on-exit"      # or "no" (default); max_restarts defaults to 3
env = ["GOOGLE_CLOUD_PROJECT"] # names host up passes from its own environment

[[host.answers]]
runtime = "gemini"
dialog = "tool-approval" # the dialog name pmcp-pty's profile reports
options = ["Allow once"] # option keys or labels

[host.browser]
allow_private = ["localhost:5173"] # host:port or host:*; pmcp-browser is public-only without it

[[host.desktop.launch]]
name = "terminal"        # what pmcp-desktop's launch tool takes
argv = ["xterm"]         # never a browser
```

`env` lists variable names, never values: `pmcp harness host up` reads each from
its own environment and passes it in that session's spawn request, so the session
gets it whether the pmcp-pty daemon started from this shell or from an installed
unit. A name that is unset or empty refuses that session (`host up` reports which),
and `pmcp doctor` shows each session's names as set or not set where it runs.

Login and authentication (`auth-*`), folder and workspace trust and hook
review dialogs are never answered: a `[[host.answers]]` entry naming one is a
configuration error, and pmcp-pty refuses them whatever a policy says. Paths
stay project-relative, so the projected files hold no host path.
`[host.browser]` and `[[host.desktop.launch]]` widen
[pmcp-browser and pmcp-desktop](browser-and-desktop.md) and act only
from the approved copy too; a launch entry that starts a browser is an error.

### Approving the host policy

Run `pmcp harness host approve` in your own terminal after `pmcp project`. It
prints the sessions, the answer rules, `mcp_write` and one sha256 over both
projected files, and approves only when you type the first 8 hex digits of
that hash. The approved copy goes to
`$XDG_STATE_HOME/pmcp/host-approvals/<project id>/` (directory 0700, files
0600; the `[sessions] state_dir` override does not apply), and
`pmcp-pty daemon --host <that directory>` loads only that copy, after checking
it still matches its own approval. A later projection that differs is
reported by `pmcp doctor` and `pmcp harness host status`, and the approved
copy stays in force until you approve again.

`approve` refuses without an interactive terminal, when `PMCP_PTY_*` or a
coding agent's session variables are set, and when an ancestor process is a
coding agent or pmcp-pty. With `[host]` declared, the `shell.host_approval`
guard (deny by default; set `[hooks.guards.shell] host_approval` to change it)
blocks agents' commands that run `host approve` or touch the approvals
directory, and their edits there.

These checks run as your own user, like the agents themselves. They stop an
accident and an agent that was told to approve; they are not a security
boundary, since any process running as you can write the approvals directory
directly. A real boundary needs the approvals stored under a different user or
owned by root.

## Host lease

`[host.lease]` configures the host-wide budget behind
[`pmcp heavy`](commands.md#heavy): heavy commands (installs, test suites,
typechecks, builds, gates) from every session and worktree on the host start
only while their lane has a free slot, their weight fits what the running jobs
leave of the budget, and the host is under its load and IO limits. It trades
throughput for stability: a queued job waits instead of overflowing memory or
IO beside the others. Turn it off (`enabled = false`) on a host that runs one
session at a time or has room for every job at once; keep it on where several
agents share one machine. It is on by default, also without the table.

`pmcp heavy` warns about a top-level `[host.lease]` key it does not know and
runs without it, because the install it wraps may be the one that brings the
pmcp that knows the key; every other command, and every nested lease table,
still refuses an unknown key.

```toml
[host.lease]
max_load = 8
max_io = 8
budget = 4
hold_warn = 1800
hold_max = 3600
heavy = ["default", ["make", "all"]]
guard = "deny"
skip_reasons = ["ci"]

[host.lease.lanes]
interactive = 2

[[host.lease.commands]]
argv = ["npm", "install"]
lane = "bulk"
weight = 3

[host.lease.profiles.gate]
max_wait = 2700
load_grace = 600
```

| Key                 | Type                       | Default                                      | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------- | -------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`           | boolean                    | `true`                                       | `false` runs every `pmcp heavy` command at once, gates without the lease and turns the guard off.                                                                                                                                                                                                                                                                                                                                                                                                           |
| `dir`               | path                       | `~/.cache/pmcp/host`                         | Where the lock file (`heavy.lock`), the admission lock, the `running/` and `waiters/` records, the holder record and `heavy.log` live. Every tool sharing the lease names the same directory.                                                                                                                                                                                                                                                                                                               |
| `budget`            | integer                    | `4`                                          | The most weight that runs at once. `1` is one job at a time.                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `gate_alone`        | boolean                    | `false`                                      | `true` starts no job of another lane while a `gate` job runs or waits, so a land's gate never shares the host with a test or build that the same calm moment let in beside it. Jobs already running finish; `tiny` jobs still start.                                                                                                                                                                                                                                                                        |
| `age_limit`         | seconds                    | `600`                                        | An `interactive` or `bulk` waiter that has waited this long goes ahead of both lanes (still behind `gate` and `hook`), oldest first, and, as the first job the budget cannot fit, stops new admissions until it fits. Short jobs that keep arriving can then no longer hold a heavy one back indefinitely. From 0.33.0 a waiter also reaches its `load_grace` here when that comes later, so it may start below `hard_factor` instead of waiting for the soft limits. `0` keeps plain lane order and grace. |
| `lanes.<lane>`      | integer                    | gate 1, hook 1, interactive 2, bulk 1        | How many jobs of a lane run at once; `0` closes the lane.                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `weights.<lane>`    | integer                    | gate 1, hook 1, interactive 2, bulk 3        | A job's weight when neither `--weight` nor a `commands` entry names one. A weight above the budget counts as the budget.                                                                                                                                                                                                                                                                                                                                                                                    |
| `commands`          | tables                     | none                                         | `argv` prefix, `lane` and `weight` for commands run without `--lane` or `--weight`; the first match wins.                                                                                                                                                                                                                                                                                                                                                                                                   |
| `tiny`              | argv lists                 | none                                         | Commands so short (a few seconds) that they take no slot and no budget (weight 0, also `--weight 0`); only the hard ceiling holds them back, and the log still records them.                                                                                                                                                                                                                                                                                                                                |
| `per_session`       | integer                    | `1`                                          | How many jobs one agent session may have queued in the interactive lane, and in the bulk lane; the next one waits outside the queue holding no place. `0` is no cap. Gate and hook are exempt.                                                                                                                                                                                                                                                                                                              |
| `marker_env`        | name                       | `PMCP_HEAVY_LEASE`                           | Set to the job's pid for the leased command; a nested `pmcp heavy` whose marker names a running job runs at once.                                                                                                                                                                                                                                                                                                                                                                                           |
| `legacy_marker_env` | name                       | none                                         | A second marker, set and honoured like `marker_env`, for a shell wrapper that shares `dir`.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `legacy_skip_env`   | name                       | none                                         | A second skip variable, honoured like `PMCP_HEAVY_DISABLE`, and set for the leased command so a nested shell wrapper runs at once.                                                                                                                                                                                                                                                                                                                                                                          |
| `skip_always`       | list of reasons            | `[]`                                         | Skip reasons honoured even for a bulk job, for callers that must never wait on the lease (a commit hook). They are allowed skip reasons too.                                                                                                                                                                                                                                                                                                                                                                |
| `skip_reasons`      | list of reasons            | `[]`                                         | The further reasons `PMCP_HEAVY_DISABLE` may carry for an ordinary command, beside the built-in `nested` and `operator`. Lower-case words (`a-z`, digits, `-`, `_`, `.`, `:`).                                                                                                                                                                                                                                                                                                                              |
| `max_load`          | number                     | the CPU count                                | A job starts only while the 1-minute load average is below this.                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `max_io`            | number                     | `8`                                          | And while IO pressure (`some`, the `io_window` average) is below this. A host without pressure files checks load only; one without a load average checks neither.                                                                                                                                                                                                                                                                                                                                           |
| `io_window`         | string                     | `avg60`                                      | Which pressure average the check reads: `avg10` follows spikes, `avg60` and `avg300` smooth them so the queue does not stall on a burst.                                                                                                                                                                                                                                                                                                                                                                    |
| `max_wait`          | seconds                    | `3600`                                       | How long the `default` profile waits; then nothing runs and the exit is 75.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `load_grace`        | seconds                    | `900`                                        | After this long waiting on the host, a job may start into moderate overload, but only while no leased job runs, so a grace never starts two jobs together. `0` is no grace.                                                                                                                                                                                                                                                                                                                                 |
| `hard_factor`       | number                     | `2`                                          | Never start, grace or not, while load or IO is at this many times its limit; such a job waits until `max_wait`, then exits 75.                                                                                                                                                                                                                                                                                                                                                                              |
| `hold_warn`         | seconds                    | `1800`                                       | A job running past this prints one warning, and `pmcp heavy status` marks it.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `hold_max`          | seconds                    | none                                         | `pmcp heavy status` flags a job past this as over the limit. Nothing is killed.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `memory_max`        | size                       | none                                         | Runs each command in `systemd-run --user --scope -p MemoryMax=<size> -p MemorySwapMax=0` where that is available, so a runaway job is killed alone. Without a reachable user manager (no `XDG_RUNTIME_DIR`, or no manager socket in it, as under `env -i` or cron) the command runs without the scope and one line on stderr says why; if `systemd-run` still cannot reach the bus, the command runs once more without it. A missing scope never fails the command.                                         |
| `heartbeat`, `poll` | seconds                    | `60`, `15`                                   | How often a waiter prints that it is still waiting, and how often the host is reread.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `profiles.<name>`   | table                      | gate 2700/600, hook 900/30                   | `max_wait`, `load_grace` and `memory_max` for `pmcp heavy --profile <name>`. The `gate` and `hook` profiles also choose their lane. Any other profile starts from the top-level values.                                                                                                                                                                                                                                                                                                                     |
| `heavy`             | argv lists, or `"default"` | `"default"` with the table, none without     | The commands the `host.lease` guard expects under the lease, as argv prefixes. `"default"`, alone or as an item of the list, names pmcp's preset: `install` (and `i`, `ci`), `test`, `build` and `typecheck` for npm, pnpm, yarn and bun (`<manager> run <script>` too), and `cargo build`, `test` and `check`. An empty list turns the guard off.                                                                                                                                                          |
| `guard`             | string                     | `observe`                                    | The `host.lease` guard's mode: `observe` logs what it would have refused (at info, so `pmcp hooks report --switch-check host.lease` reads it at the default log level), `warn` tells the agent, `deny` refuses with the command to run instead (`pmcp heavy -- <command>`), `off`. A command already wrapped passes. Run a week in `observe`, read the report, then set `deny`.                                                                                                                             |
| `io.enabled`        | `"auto"` or boolean        | `"auto"`                                     | Each leased job runs in its own `systemd-run --user` scope and gets its lane's `io.weight` where the cgroup v2 io controller reaches the user manager; elsewhere nothing changes. `true` also says when it could not; `false` never. The weights only divide the disk when the kernel's io.cost model and qos fit it: [`pmcp host io`](commands.md#host) measures the disk and checks both.                                                                                                                 |
| `io.weights.<lane>` | integer                    | gate 500, hook 300, interactive 100, bulk 25 | The scope's `io.weight` per lane (1 to 10000).                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `io.max.<lane>`     | string                     | none                                         | An `io.max` line for the lane's scopes, such as `"259:0 wbps=50000000"`; the device is this host's to name.                                                                                                                                                                                                                                                                                                                                                                                                 |
| `settle_window`     | seconds                    | `60`                                         | After a leased job ends, its own leftover IO may hold the queue only this long: then a waiter starts on a moderately busy host (below `hard_factor`). `0` turns it off.                                                                                                                                                                                                                                                                                                                                     |
| `usage_cap`         | bytes                      | `5000000`                                    | `usage.jsonl` (one record per run) moves to `usage.jsonl.1` past this size.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `job_log_bytes`     | bytes                      | `4194304`                                    | Each job's stdout and stderr are kept in its ticket (`<dir>/tickets/<id>/log`), moving to `log.1` past this size; `pmcp heavy result <id> --log` prints them. `0` keeps nothing for blocking runs, which then write to the terminal directly; a submitted job always keeps its output.                                                                                                                                                                                                                      |

Lanes, in the order a short budget goes to them: `gate` (a land's gate),
`hook` (commit-hook work, a short slot that skips the host wait unless the host
is past `hard_factor`), `interactive` (the tests, builds and
typechecks a session waits on now, the default) and `bulk` (batch runs,
experiments, bootstraps, installs). Within a lane the oldest waiter goes first,
and the first waiter the remaining budget cannot fit holds back the ones behind
it, so a heavy job is not starved by lighter ones. Admission and release happen
under a short lock beside the records, and dead processes' records are dropped
on every admission, so running weight never exceeds the budget and a crashed
job frees its share.

`pmcp heavy --now --reason <text>` (or `PMCP_HEAVY_NOW=<reason>` in a script) is
the operator's emergency bypass ([the operator](#the-operator)): the command starts at once, outside the lanes, the budget
and the host check, and never exits 75, but it needs a reason, is logged as a
`bypass` line, shows as `bypass running` in status and counts its weight, so the
other jobs' admission sees its load. It is not the off switch below.

Every run appends one record to `usage.jsonl` beside the lease files: the
command's signature (the program and the lower-case words before its first
option, path or value; never argument values or the environment), the package
directory relative to the project, lane, weight, how it started (queue, grace,
bypass), exit code, wall time, user and system CPU time, peak RSS and bytes read
and written. CPU time comes from the reaped process tree; peak RSS and IO come
from the job's cgroup when it runs in a scope, else from `/proc` sampled once a
second. `pmcp heavy stats` summarises them per signature. The weights are still
the configured ones.

`PMCP_HEAVY_DISABLE=<reason>` (or the `legacy_skip_env` variable) skips the
lease for an ordinary command: `pmcp heavy` runs it at once, logs the reason,
and keeps it as `skip` in the command's usage record, and the guard lets a
command that sets it pass. The reason is one of a closed set: `nested`, which
pmcp sets itself for a wrapper inside a leased job and honours only while a
leased job encloses the command; `operator`, honoured only for
[the operator](#the-operator); and the names in `skip_reasons` or `skip_always`.
Any other reason runs nothing: `pmcp heavy` exits 2 naming the allowed reasons,
logs a `skip-invalid` line and records `skip_invalid`, so the share of skipped
runs reads by reason in `pmcp heavy stats`. The skip is bounded: a bulk job (an install, a
whole test suite, a full build), put in the `bulk` lane by `--lane bulk` or by
a `commands` entry, still queues in that lane, with a line on standard error
saying the skip was not honoured and `skip_refused` in its usage record. The
`skip` or `skip-refused` line in `heavy.log` (`env=`) and the record's
`skip_env` name the variable that carried the skip;
`--now --reason <text>` is the emergency path for it. A bulk job nested in a
leased job runs at once on the lease marker, as any nested job does.
`pmcp heavy stats` shows how many runs skipped the lease, so a bypass that
became the norm shows. `enabled = false` is the switch for a host or project
that does not want the lease at all.

A reason listed in `skip_always` is honoured for bulk jobs too, for a caller
that must never wait on the lease, such as a commit hook:

```toml
[host.lease]
skip_always = ["git-hook"]   # PMCP_HEAVY_DISABLE=git-hook runs even a bulk job at once
skip_reasons = ["ci"]        # PMCP_HEAVY_DISABLE=ci runs an ordinary command at once
```

The files extend those of a shell wrapper that takes the same lock with
`flock`: records hold `key=value` lines (`pid`, `since`, `started`, `cwd`,
`label`, then pmcp's `lane`, `weight`, `queued`, `session`), and `heavy.log` has
one tab-separated line per event (`<UTC time>`, `<pid>`,
`acquired|released|timeout|grace|skip`, `<details>`), pmcp appending to the
details only. Each running pmcp job holds the lock file shared, so a wrapper
holding it exclusively counts as the whole budget, and a wrapper waits until no
pmcp job runs. Point `dir`, `legacy_marker_env` and `legacy_skip_env` at such a
wrapper's values and the two exclude each other while both are in use. A
wrapper does not join the lanes, so the order and the budget are complete only
once every caller uses `pmcp heavy`.

## Browser and desktop for agents

pmcp-browser and pmcp-desktop, and how to declare them: [Browser and desktop](browser-and-desktop.md).

## Claude permission rules

`[permissions.claude]` declares Claude Code permission rules. `pmcp project`
adds them to `permissions.allow`, `permissions.ask` and `permissions.deny` in
`.claude/settings.json` when `claude` is in `[targets] tools`:

```toml
[permissions.claude]
ask = ["Read(.env)", "Read(**/*.bak.*)", "Bash(git push:*)", "Bash(git stash:*)"]
deny = ["WebFetch(domain:internal.example)"]
```

| Table                  | Keys                                                                                                                                                     |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `[permissions.claude]` | `allow`, `ask`, `deny`: lists of native Claude rules, kept verbatim. Repeats within a list are dropped; one rule in two lists is an error. No other key. |

Each rule is a Claude permission expression: a tool name (`Bash`, `Read`,
`Edit`, `Write`, `Glob`, `Grep`, `WebFetch`, `WebSearch`, `Agent`, `Task`,
`Skill` and the other built-in tools), optionally followed by a specifier in
parentheses, or an MCP name such as `mcp__docs` or `mcp__docs__search`.
`WebFetch` takes `domain:<host>`; a `Bash` prefix `:*` must end the specifier.
pmcp checks only this structure. It never expands globs or rewrites paths, so
`Read(.env)` stays `Read(.env)`.

pmcp owns only the entries it inserted, and records them in `pmcp.lock`. A rule
that was already in the list is borrowed: it satisfies the declaration but
stays unmanaged and survives when the declaration goes. Entries pmcp did not
write are never removed or reordered, and `defaultMode` and every other
setting are left alone. A missing table declares nothing; an empty list, a
removed list or a removed table removes the entries pmcp owns in that list.

`pmcp project --check` reports `drift` for a declared rule that is missing and
for an owned rule that is no longer declared. It reports `conflict` when an
owned entry was edited or removed by hand, or when the list is not a list of
strings; `pmcp project` then refuses to write until the native file is
reviewed. `pmcp doctor` shows how many entries each list owns and borrows, or
`none declared`.

A declared rule that also sits unmanaged in another list, for example a hand
written `deny` for a rule declared in `ask`, is an `overlap`. Claude's own
precedence decides it, so `--check` and `doctor` show it as a warning and
nothing is removed or refused. `pmcp project` also refuses to write when
`.claude/settings.json` changed while it was planning; run it again.

Codex is never written: its native command rules are a separate feature, and
the hook guards stay its enforcement.

## Unified project MCP configuration

Declare each MCP server once in pmcp.toml. The projector writes the native
project files for all selected runtimes. A server can narrow its targets:

```toml
[mcp.docs]
url = "https://example.com/mcp"

[mcp.private-api]
url = "https://example.com/private-mcp"
targets = ["claude", "codex", "gemini", "grok"]
bearer_token_env_var = "PRIVATE_MCP_TOKEN"
header_env = { "X-Workspace" = "PRIVATE_MCP_WORKSPACE" }

[mcp.local-service]
command = "my-mcp-server"
env_vars = ["MY_SERVICE_KEY"]
cwd = "${PROJECT_ROOT}"

[mcp.local-service.native.codex]
startup_timeout_sec = 30

[mcp.local-service.native.gemini]
timeout = 120000
```

url means Streamable HTTP; Gemini receives httpUrl. Legacy SSE is not imported
as HTTP. headers contains literal nonsecret headers, header_env maps header
names to environment variable names, and bearer_token_env_var references a
token without writing its value. With auth = "native" (the default), each runtime
retains its own OAuth session.
Antigravity HTTP header projection is not qualified and is rejected; explicitly
limit those servers to supported targets. tools maps to Gemini includeTools and
Codex enabled_tools; it is not a cross-runtime security boundary. Native timeout
options retain each runtime's documented names and units. Unknown fields fail.

Import explicitly selected native configurations. Preview is the default:

```sh
pmcp project import-mcp --source claude:/path/to/native.json
pmcp project import-mcp --source codex:/path/to/config.toml --name docs --write
pmcp project
pmcp project --check
```

Repeat source and name to select multiple inputs. Conflicting aliases, missing
requested names, unsupported authentication fields and credential-bearing URLs
block import. Source contents and credential values are not printed. Sources
are never rewritten. Review plugin-provided servers separately to avoid
duplicating a server the runtime already loads.

Literal stdio environment values remain in their source file. The importer
stores an env_from reference containing file and an RFC 6901 JSON pointer:

```toml
[mcp.local-service.env_from.MY_SERVICE_KEY]
file = "~/.config/my-client/settings.json"
pointer = "/mcpServers/local-service/env/MY_SERVICE_KEY"
```

The generated entry invokes pmcp project exec-mcp for that declared server.
It reads only the referenced values and passes them to the child process, using
inherited stdio. JSON and TOML sources are supported. The source must remain
available; rotating its value takes effect on the next server launch. A project
installed CLI is referenced relative to the project; otherwise pmcp must be on
PATH. Configurations using env_from require this release on every runtime host.

Writes retain private backups in ~/.cache/pmcp/project-backups, outside the
project. Receipts record file hashes and absent paths. A conflicting unmanaged
native alias is refused before projection writes. The managed TOML block and
JSON keys preserve unrelated settings. Inspect the reported backup before
restoring any file that another process may have edited.

Configuration references: [Codex](https://developers.openai.com/codex/config-reference/),
[Claude Code](https://code.claude.com/docs/en/mcp),
[Gemini CLI](https://geminicli.com/docs/tools/mcp-server/),
and [Grok Build](https://docs.x.ai/build/features/mcp-servers).

### Antigravity

Antigravity receives a native project plugin at `.agents/plugins/pmcp-mcp` with
`plugin.json` and `mcp_config.json`. Projection removes only lock-owned entries
from the earlier `.agents/mcp_config.json` artifact and backs up both layouts.
Antigravity's global mcp list does not enumerate project plugin servers;
validate the generated plugin with `agy plugin validate`.
Its HTTP entries use `serverUrl`, accepted by the installed plugin validator.

## OpenCode project support

Add opencode to targets.tools to project MCP entries into the project-root
opencode.json. PMCP owns only its declared mcp entries and user-only skill
permissions; existing provider, model, other servers and permission rules are
preserved. An unmanaged conflicting entry is refused. JSONC projection is not
supported; reconcile a project opencode.jsonc before projecting opencode.json.

Local servers use type=local, a command array and environment. Remote servers
use type=remote, url and native {env:NAME} header references. Optional
mcp.<name>.native.opencode.timeout uses milliseconds. Per-server tool filtering,
MCP configuration import and mailbox runtime binding are not qualified for
OpenCode; explicitly limit those servers to other targets when needed.

OpenCode discovers .agents/skills directly, so PMCP creates no skill copies or
links. For invocation=user, projection sets permission.skill.<name> to deny:
the model's skill list omits that name, while the native /<name> command still
loads its original SKILL.md and accepts user arguments (measured: see
[Compatibility](compatibility.md#installation-and-packaging)). It controls automatic skill selection, not
arbitrary file access. Native global skill discovery remains a user preference.

pmcp doctor checks opencode debug skill and opencode mcp list without calling
a model. Discovery does not imply automatic visibility or native tool invocation.
Memory reporting, shell-hook enforcement, canonical agent projection and
terminal-harness support are not part of this target's current qualification.
OpenCode does not run Claude project hooks automatically.

See the [OpenCode MCP configuration](https://opencode.ai/docs/mcp-servers/),
[Agent Skills](https://opencode.ai/docs/skills/) and
[configuration precedence](https://opencode.ai/docs/config/).

## Shared remote MCP authentication

Use `auth = "pmcp"` to let Claude, Codex, Gemini, Antigravity, Grok and
OpenCode share one remote MCP login (only the Claude and Codex entries have run
live):

```toml
[mcp.remote]
url = "https://example.com/mcp"
auth = "pmcp"
targets = ["claude", "codex"]
```

Run `pmcp project`, then `pmcp mcp login remote`. The projected stdio entries
run `pmcp project exec-mcp remote`; the proxy connects to the declared Streamable
HTTP endpoint. The login command prints an authorization URL without opening
a browser. Complete the loopback callback or paste the callback URL or code.
For a later completion, use `pmcp mcp login remote --no-wait`, then
`pmcp mcp login remote --code <callback-url-or-code>`. Issuers must support
PKCE S256 and dynamic client registration, or supply `--client-id` for a
pre-registered public client. Discovery follows the resource's OAuth metadata.

For bearer authentication, declare `bearer_token_env_var` and run login with
that variable set, or pass `--bearer-env <variable-name>`. The value is stored
privately and is never projected into runtime configuration or printed.
`pmcp mcp status remote` reports only credential presence, UTC expiry and scopes.
`pmcp mcp logout remote` clears the local credentials and requests remote
revocation when the issuer advertises it.

Credentials live in `$XDG_STATE_HOME/pmcp/credentials/<name>.json`, defaulting to
`~/.local/state/pmcp/credentials/`. Files use mode 0600 and the credential
directory uses mode 0700. Credentials are bound to the declared server URL.
Processes reread credentials under an OS lock before refreshing; refresh-token
rotation is stored atomically. This implementation requires the `flock` command.
An expired or revoked session reports an authentication error rather than
starting interactive login inside the MCP connection.

The CLI must be installed in the project or available as `pmcp` on PATH.
Codex receives environment-name references for `XDG_STATE_HOME` and any declared
header environment variables. `auth = "native"` preserves existing entries,
OAuth ownership and env_from behavior. Provider authentication remains native.

## Hooks

Guards, checks and session bookkeeping for every targeted runtime, and which runtime supports
what: [Hooks](hooks.md).

## Sessions

Sessions coordinate agents working in one repository and its worktrees. State
lives in one directory shared by every checkout of the repository.

| `[sessions]` key | Type   | Default                                                     | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------- | ------ | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `store`          | string | `"files"`                                                   | The only store.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `state_dir`      | path   | `$XDG_STATE_HOME/pmcp/projects/<id>` (`~/.local/state/...`) | `<id>` is the first 16 hex digits of the sha256 of the git common directory. `~`, `~/` and `$HOME/` expand to the home directory and a relative path is relative to the main checkout: the directory holding `pmcp.toml`, taken in the worktree of the git common directory, so the main checkout and every linked worktree share one state. Outside git it is relative to the directory holding `pmcp.toml`. The hooks, the Claude Code session panes and the git commands resolve it the same way; so does `[git.mainline.gate] tree`. |
| `pause_file`     | path   | `<state dir>/pause.json`                                    | Where the pause lives: absolute, `~/…`, `$HOME/…`, or `${gate_dir}/…` for the directory of the gate tree (so it follows `[git.mainline.gate] tree_env`). Point it at the file another tool already pauses the same work with; `pmcp sessions pause` and `resume`, `/pmcp pause`, the `[sessions.pause]` guard, `pmcp git deliver` (`--during-pause` still overrides) and `pmcp git sync` then all read and write that file. Its format is in [Shared file formats](git-workflow.md#shared-file-formats).                                 |

`store` and `state_dir` alone enable nothing; each feature has its own table:

| Table                      | Keys                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Effect                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `[sessions.registry]`      | `liveness` (`"pid_heartbeat"`, the only value), `stale_minutes` (default `30`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Records each session with its process and heartbeat; `pmcp sessions status` lists them.                                                         |
| `[sessions.pause]`         | `mode` (`deny` default, `ask`, `warn`, `off`), `refuses` (`"mutating"`), `scripts` (regular expressions, default `[]`: a `node` script matching one also counts as mutating, e.g. your own delivery or sync script), `commands` (argv prefixes that also count, replacing the default `docker` compose/build/push/run/rm/stop/restart and `wrangler` deploy/publish/secret), `script_names` (regular expressions for `bun`, `npm`, `pnpm` or `yarn run <name>`, default `["^git:", "^docker:", "^deploy", "^release", "^publish"]`); git commits, pushes and the like and package installs always count | While `pmcp sessions pause` is in effect, edits and mutating commands are refused for every session but the one that paused; reading continues. |
| `[sessions.broadcast]`     | `keep` (default `10`), `deliver_on` (default `["session_start", "prompt", "before_tool"]`; also `after_tool`, `stop`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Delivers `pmcp sessions broadcast` text once to each session, as context on the listed events.                                                  |
| `[sessions.leases.<name>]` | `path` (string, shown in the message and used by git delivery), `blocks` (required list of argv prefixes), `file` and `events` (optional paths: absolute, `~/…`, or `${gate_dir}/…` for the directory of the gate tree)                                                                                                                                                                                                                                                                                                                                                                                 | While another session holds lease `<name>`, commands starting with a listed prefix are denied until its delivery finishes.                      |
| `[sessions.roles.<name>]`  | `agent_type` (default `<name>`, also matches `plugin:<name>`), `allow_edits` (default `false`), `allow_commands` (list of argv prefixes, default `[]`)                                                                                                                                                                                                                                                                                                                                                                                                                                                  | A subagent of that type may edit only if allowed and run only the listed commands. Claude only.                                                 |

These tables have no `mode`, except pause. Without `[sessions.registry]` no
session is recorded, and `[ui.claude]` refuses to project.

### The operator

The operator is you: the person who governs the agent sessions. A few verbs are yours alone,
because an agent running them would govern the others: `pmcp sessions pause` and `resume`,
`pmcp heavy --now` (and `PMCP_HEAVY_NOW`), `pmcp heavy promote --now`,
`pmcp heavy cancel --force` on another session's job, and `pmcp git deliver --during-pause`.
Signing a broadcast or a message as `operator` is yours too. `[sessions.operator]` says how
pmcp recognises you:

| Key          | Type   | Default | Meaning                                                                                                                                                                                                                                                            |
| ------------ | ------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `via`        | string | `"tty"` | `"tty"`: an interactive terminal (standard input) with no agent runtime among the command's parent processes and no agent's environment markers. `"token"`: `PMCP_OPERATOR_TOKEN` equals the contents of `token_file`, wherever the command runs (a script, cron). |
| `token_file` | path   | none    | With `via = "token"`: absolute or `~/…`, outside the project, readable by its owner only (mode 600); pmcp refuses a file others can read.                                                                                                                          |

```toml
[sessions.operator]
via = "token"
token_file = "~/.config/pmcp/operator-token"
```

Run from an agent session, an operator verb exits 1 with
`<verb> is the operator's to run: <why>. Ask the operator to run it from their own terminal`,
and changes nothing; the agent relays the request to you. With any session feature declared,
the `pmcp.operator_verbs` guard ([Hooks](hooks.md)) also refuses these command lines in the
agent's runtime, before they run. Every session runs as the same user, so this stops
instructed agents and accidents rather than a determined process: for a hard boundary run the
agents under another user, where a token file only you can read keeps them out.

### `[sessions.mailbox]`

Addressed messages between sessions, and between you and them. A missing table leaves
the mailbox off; a declared one, even empty, turns it on.

| Key              | Type     | Default                                                    | Meaning                                                                                                                                                                      |
| ---------------- | -------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`        | bool     | `true`                                                     | `false` keeps the table but turns the mailbox off.                                                                                                                           |
| `ttl_minutes`    | number   | `1440`                                                     | Default lifetime of a message; `--ttl` overrides it per message.                                                                                                             |
| `max_delivered`  | number   | `5`                                                        | At most this many new messages are shown at once, plus a count of the rest.                                                                                                  |
| `audit`          | bool     | `true`                                                     | Append a line per sent, delivered, acked and expired event.                                                                                                                  |
| `wake`           | bool     | unset                                                      | Unset, a message to named recipients wakes them and one to `all` does not. `true` wakes on every send; `false` wakes only with `--wake`.                                     |
| `events`         | string[] | `["session_start", "prompt", "before_tool", "after_tool"]` | Hook events the mailbox listens on; `["session_start", "prompt"]` avoids per-tool hooks (mid-turn messages arrive on the next prompt).                                       |
| `rewake_after`   | number   | `5`                                                        | Minutes after which an undelivered direct message wakes each recipient not yet shown it once more; `0` disables.                                                             |
| `escalate_after` | number   | `30`                                                       | Minutes after which the sender and the `escalate_to` role get one notice per recipient still not shown it, at least `rewake_after` after the rewake; `0` disables.           |
| `escalate_to`    | string   | `"orchestrator"`                                           | Who gets the escalation notices besides the sender: a role name, `role:<name>`, or `alias:<name>` (a main session holds no role, so an orchestrator desk is named by alias). |

Each message is one file, `<state>/messages/<id>.json`, created atomically and
never rewritten: `id`, `from` (session and alias), `to`, `subject`, `body`,
`createdAt`, `expiresAt`, `replyTo`, `once`, `wake: false` when the send
woke no one (`--no-wake`, a message to `all`, or `wake = false`), and
`kind: "escalation"` on the follow-up's notices. `to` lists selectors: `all`,
`session:<id>` (a prefix of at least eight characters works, and `send` also
takes the bare short id `pmcp sessions status` prints; a prefix two recorded
sessions share is refused), `alias:<name>`,
`role:<name>` (a `[sessions.roles]` name or the agent type), or `worktree:<path>`
(a linked worktree's path, or its directory name; `desk:<path>` is an older
spelling that still works). A message to `all` reaches the
sessions that were running when it was sent; a session the registry records
later does not get earlier broadcasts. Delivery and acknowledgement are
empty markers under `<state>/inbox/<session>/`, so a message is never edited
for them. `<state>/messages.jsonl` is the append-only audit.

The hooks deliver each unacknowledged message addressed to a session once,
through that runtime's context channel; on a runtime that does not show
context at an event, the notice is held for the next one that does. Later
events notice only messages that arrived since, with a count of earlier
unacknowledged ones. Delivery is recorded and never counts as an
acknowledgement. A message sent with `--once` says it is a one-time request,
so the recipient does not keep its instructions as standing rules.

```sh
pmcp sessions send --to alias:reviewer --to role:delivery --subject deploy --once "Hold the deploy until 14:00"
echo "longer body" | pmcp sessions send --to all -
pmcp sessions inbox [--session <id>] [--all] [--json]
pmcp sessions ack <id>... [--session <id>]
pmcp sessions reply <id> "Done"
pmcp sessions send --no-wake --to alias:reviewer "No hurry: read at your next turn"
pmcp sessions sent
pmcp sessions sweep
```

Without a wake, an idle recipient sees mail only at its next event. A `send` or
`reply` to named recipients (any selector but `all`) therefore also starts a turn
in each idle recipient whose runtime allows it; `--no-wake`, or `wake = false` in
the table, leaves the mail for the next event. A message to `all` wakes only with
`--wake` or `wake = true`. A recipient in the middle of a turn is not interrupted:
pmcp-pty defers the turn until it is idle, and a session outside it that its hooks
recorded as working gets no post at all (outcome `deferred`); its hooks deliver the
mail at their next event. One recorded as working with no hook event for ten
minutes, such as after an interrupted turn, is woken as an idle one.
The woken session's hooks then deliver
the mail as usual; the wake itself carries only a count, the subjects and one
exact command to run, `pmcp sessions inbox --session <id>`. Each attempt is an
audit line (`woken`, with the transport and channel), and `pmcp doctor` shows
each live session's last wake. The wake line `send` prints names the target's
state as the runtime reports it (for example `idle`, `shell` or `busy`), or
`held for approval` (below). `pmcp sessions sent [<id>]` reads the audit and the
inbox markers back: for each message you sent, each recipient is `queued`,
`deferred` (busy, not posted), `held` or `refused` (the Claude session holds the
wake for approval or refuses it, so no turn started), `woken`, `delivered` (its
hook showed the message) or `acked`, with the time of each; the wake time and
outcome are those of the latest attempt. `pmcp sessions status` adds, per live session, how many messages it has
not been shown (`unread`) and not acknowledged (`unacked`), with the age of the
oldest.

A direct message (any selector but `all`, and not a broadcast) that a live
recipient has still not been shown is followed up. Each selector is answered on
its own. An `alias:`, `role:` or `worktree:` selector is answered once any
session it names was shown or acknowledged the message, and the answer outlives
that session, so one restarted under the same name is not owed it again. For a
role this means one holder seeing the message is enough for every holder. A
`session:` selector is answered per session. In a message to `alias:docs` and
`role:orchestrator`, a delivery to the orchestrator leaves `docs` owed. An
acknowledgement from a session the message does not name, or from outside a
session under `--by <name>`, answers nothing; the operator's own
`pmcp sessions ack` in their shell ends the follow-up for every recipient. After `rewake_after` minutes
pmcp wakes that recipient once more (audit line `rewoken`, then the usual
`woken`). That is the only rewake, even when the recipient was busy and the
wake was deferred. `wake = false` turns the rewake off, and a message sent with
`--no-wake` is never woken again, only escalated. Once the message is
`escalate_after` minutes old and the rewake is at least `rewake_after` minutes
past (or off), pmcp sends one notice, from `pmcp mailbox` with the subject
`undelivered mail: <target>`, to the sender when it was a session and to
`escalate_to` (a bare name is `role:<name>`), naming the target, the message id and its age (audit line
`escalated`). A message that no live session matches and nobody was shown gets
one notice after `escalate_after`, with the subject
`undelivered mail: no live session matches <selectors>`. Notices carry
`kind: "escalation"`, which no `send` sets, and are never followed up
themselves. Each step happens once per message and recipient, however many
processes run it; a notice that could not be sent is tried again by a later
tick (audit line `escalate-failed`). A set `rewake_after` or `escalate_after`
may not exceed `ttl_minutes`. A delivery or an acknowledgement ends the
follow-up, as above.

Follow-ups run only when something ticks. The hooks start `pmcp sessions tick` in
the background at most once a minute per project, when a step is owed, and never
wait for it, so they cover a project while any of its sessions runs hooks. To
cover a project where every session is idle, run `pmcp sessions tick` in the
project from a host timer, such as a cron line or a systemd timer every minute.

- Any runtime hosted by pmcp-pty: the session-start hook records the host's
  socket, session and instance from `PMCP_PTY_*` when the host is the
  runtime's parent or grandparent (a runtime started from a hosted session's
  shell inherits the variables but is not recorded). `send --wake` asks the
  host for one short `turn`; the host picks the channel (Claude inbox, OpenCode
  server, Codex queue, Grok leader or a guarded screen write) and its receipt
  is in `send --json`. A refused turn, such as one behind an open dialog,
  leaves the mail for the next event. The same hooks report each turn's start
  and end (with the last assistant message) and permission notices to the
  host, which ends a turn on that before trusting the screen. A hosted
  session gets mail only on the wake turn itself (a prompt starting
  `pmcp mail:`): as context on other prompts the notice took over turns
  pmcp-pty sent. The two items below are for sessions pmcp-pty does not host.
- Claude Code: through the session's documented
  [cross-session inbox](https://code.claude.com/docs/en/cross-session-messaging),
  found in `~/.claude/sessions/<pid>.json`, which pmcp only reads. The target's
  own inbound controls apply: a session in `bypassPermissions` holds the wake for
  approval unless your user settings (`~/.claude/settings.json`) set
  `"crossSessionInbound": "accept"`; a project setting cannot accept. A held
  wake is dropped after 5 minutes, and a wake can approve nothing. The hooks
  record each Claude session's permission mode, so `send` says `held for
approval` and `pmcp doctor` warns about such a live session; pmcp never
  edits the setting.
- OpenCode: `POST /session/<id>/prompt_async` on the server the session runs
  on, which the generated plugin records; HTTP basic auth from
  `OPENCODE_SERVER_PASSWORD` (user `OPENCODE_SERVER_USERNAME`, default
  `opencode`).
- Codex, Gemini, Antigravity and Grok outside pmcp-pty have no supported way to
  start a turn in a running session; their mail waits for the next event.
  `pmcp sessions status` and `pmcp doctor` show which live sessions can be
  woken.

`--session <id>` acts as that session and `--by <name>` as a named sender
outside one; the notice a session receives spells out its commands with its
own `--session`. Those commands, and the wake text, say `pmcp` only when the
`pmcp` on PATH is the CLI that projects this checkout (its own install, else
the one that last projected it); otherwise they name that CLI as
`node '<path>/dist/cli.js'`, and `pmcp doctor` warns. Without either, a command run inside a runtime acts as that
runtime's session: the live session whose runtime process is its nearest
ancestor, else the id the runtime exposes to tool commands
(`CLAUDE_CODE_SESSION_ID`, `CODEX_THREAD_ID`, `ANTIGRAVITY_CONVERSATION_ID`,
`GROK_SESSION_ID`; Gemini and OpenCode expose none). When it cannot tell, it
warns and acts as `operator`. `sweep` also deletes expired messages and their
markers.

`pmcp sessions status` and `pmcp doctor` name live sessions that should be
restarted to get the current hooks: one started under an older (or untracked)
`policy.json`, which matters when new hook events were added, and a Codex
session started before `.codex/hooks.json` last changed, since Codex reads its
hook file only when a session starts.

With the mailbox on, `pmcp sessions broadcast` also sends its text as a
message to `all`, and the mailbox delivers it instead of
`[sessions.broadcast]`; `broadcast.json` and each session's `seenBroadcast`
are still written, so `pmcp sessions status`, the session list and the
Claude Code session panes read broadcasts as before. `unbroadcast` withdraws those
messages too.

## Owners

`[[owners]]` says who looks after a path, so an agent that edits or delivers it
is told whom to tell. It only informs and never refuses.

| Key     | Type      | Default  | Meaning                                                                                                                  |
| ------- | --------- | -------- | ------------------------------------------------------------------------------------------------------------------------ |
| `paths` | glob list | required | Globs relative to the directory holding `pmcp.toml`, as in `[budget] forbid_paths`; a directory covers what is below it. |
| `owner` | string    | required | The person, team or session that looks after them.                                                                       |
| `note`  | string    | none     | What to do, such as whom to ask first.                                                                                   |
| `mode`  | string    | `"warn"` | `warn` tells the agent; `observe` only logs that the path was edited.                                                    |

With `warn`, an agent that edits a matching file gets one line of context after
the edit, `pmcp owners: <path> belongs to <owner>: <note>`, once per owner per
session; `pmcp git deliver` prints the same line, with how many more delivered
paths matched, for each owner its commits touch. Declaring `[[owners]]` projects
the hook bundle. [`pmcp owners <path>`](commands.md#owners) answers for any path.

```toml
[[owners]]
paths = ["services/auth", "services/billing"]
owner = "hub team"
note = "tell them before you land a change here"
```

## Git workflow

Worktrees, delivery to the mainline and main checkout sync: [Git workflow](git-workflow.md).

## Budget

`[budget]` sets limits on what every agent session loads and on paths the
project keeps out of its tree. `pmcp project --check` exits 4 when one is
exceeded, naming each, and `pmcp status` reports the measurements beside the
limits (its JSON gains `budget: {rows, problems}`) without judging them: an
exceeded limit is not drift and leaves its exit code alone, so `project --check`
stays the one judge. Every key is optional; nothing is checked without the
table.

| Key             | Type      | Meaning                                                                                                                                                              |
| --------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `root_bytes`    | integer   | Largest size of each of `AGENTS.md`, `CLAUDE.md` and `GEMINI.md` at the root that is a file (a symbolic link to another is not measured twice).                      |
| `root_lines`    | integer   | Largest line count of the same files.                                                                                                                                |
| `package_bytes` | integer   | Largest size of each tracked `AGENTS.md` below the root, and of each `[rules.packages] file`.                                                                        |
| `skills_max`    | integer   | Most skills under `.agents/skills` (each a folder with a `SKILL.md`), the skills every runtime is offered.                                                           |
| `forbid_paths`  | glob list | Tracked paths that must not exist: `*` within a segment, `**` across segments, `?` one character; a glob naming a directory covers everything below it (`docs/adr`). |

```toml
[budget]
root_bytes = 16000
root_lines = 300
package_bytes = 8000
skills_max = 40
forbid_paths = [".spec/**", "docs/adr"]
```

A project whose document limits another checker judges leaves those keys out of
`[budget]` and keeps the numbers in `[budgets]` instead.

## Budgets

`[budgets]` holds byte and line limits per path glob, so the numbers live in one
place while another tool judges them. Each key is a project-relative glob, as in
`forbid_paths`, and each value an inline table with `bytes`, `lines` or both
(whole numbers from 1); any other key, or an entry with neither, is a
configuration error. pmcp validates the table and judges none of it: neither
`project --check` nor `status` measures it. A checker reads it from `pmcp.toml`
at the TOML path `budgets` (how overlapping globs combine is the checker's), and
an [external guard](hooks.md#hooksguardsexternal) can run that checker on every
edit of a matching file.

```toml
[budgets]
"**/AGENTS.md" = { bytes = 4096 }
"AGENTS.md" = { bytes = 12288, lines = 200 }
```

## Logging

| `[logging]` key | Type   | Default                                          | Allowed                                   |
| --------------- | ------ | ------------------------------------------------ | ----------------------------------------- |
| `level`         | string | `"info"`                                         | `error`, `warn`, `info`, `debug`, `trace` |
| `format`        | string | `"jsonl"`                                        | `jsonl` only                              |
| `max_file_mb`   | number | `20`                                             | greater than 0                            |
| `keep_days`     | number | `14`                                             | greater than 0                            |
| `redact`        | list   | `["secret_values", "prompt_text", "env_values"]` | any subset                                |
| `components`    | table  | `{}`                                             | `<component> = "<level>"`                 |

The `PMCP_LOG` environment variable overrides the level. `[hooks] error_log`
switches hook logging on or off. Read the logs with `pmcp logs`. Guard verdicts are logged at
`debug` from the `hooks.entry` component, so `components = { "hooks.entry" = "debug" }`
records them without raising the rest; see [Hooks](hooks.md#hooksguardsgroupname).

## Claude session panes

`[ui.claude]` installs the session panes into Claude Code: `sessions_pane`,
`status_band`, `commands` and `hold_foreign_edits`, all booleans defaulting to
`true`. `hold_foreign_edits` asks before editing a file another live session
edited. The panes and the hold know linked worktrees by `[git.worktrees] root`
(default `.claude/worktrees`). It needs `[sessions.registry]`, and is written only when `claude` is
in `[targets] tools`. Without the table nothing is installed. `pmcp doctor`
shows the projected switches, or a failure until `pmcp project` writes them; it
cannot tell whether a running Claude Code loaded the session panes.

The panes show what `pmcp sessions status --json` reports, so they list the sessions of
every runtime, and `/pmcp broadcast <text>` and `/pmcp unbroadcast` run
`pmcp sessions broadcast` and `unbroadcast`: the broadcast is kept in the history and, with
`[sessions.mailbox]`, mailed to every session. They use the project's own
`node_modules/.bin/pmcp`, else `pmcp` on `PATH`; when it gives no answer the band says so and
keeps the sessions it read last.

`status_command` adds one line of the project's own to the band, such as a deploy in
progress. It is a command as a list of words, run in the project root each time the panes
refresh, without a shell:

```toml
[ui.claude]
status_command = ["node", "scripts/status-line.mjs"]
```

The first non-empty line it prints is shown, cut to 120 characters, with control characters
removed. It has one second; a slower command, a failing one or an empty answer shows nothing
and changes nothing else. It runs in every Claude Code session of the project, so keep it a
cheap read.

`pmcp sessions pause` and `resume` are the operator's and refuse inside an agent session.
`/pmcp pause <reason>` and `/pmcp resume` are typed by the person at the keyboard, so they
write and remove the pause file the hooks read (`[sessions] pause_file`, else `pause.json`
in the state directory). An agent cannot run a slash command, so the pause stays a person's.

## A complete example

A project with two runtimes, the full guard set, sessions, the git workflow and
a team marketplace:

```toml
[catalog]
workspaces = [".", "packages/*"]

[targets]
tools = ["claude", "codex"]

[mcp.skills]
command = "node"
args = ["${PROJECT_ROOT}/node_modules/@modootoday/pmcp/dist/cli.js", "serve"]

[skills.deploy]
invocation = "user"

[agents.reviewer.claude]
tools = "Read, Grep, Glob"
model = "inherit"
effort = "high"

[hooks]
targets = ["claude", "codex"]
ask_fallback = "deny"

[hooks.guards.shell.in_place_edit]
mode = "ask"

[hooks.guards.shell.heredoc]

[hooks.guards.shell.stdin_interpreter]

[hooks.guards.shell.compose_teardown]

[hooks.guards.shell.host_approval]

[hooks.guards.shell.secret_exfiltration]
mode = "graded"

[[hooks.guards.shell.secret_exfiltration.value_commands]]
binary = "secrets-cli"
read = ["read", "env get"]
publish = ["deploy", "secret put", "secret delete"]

[hooks.guards.shell.runaway_regex]
threshold = 255

[hooks.guards.shell.self_matching_wait]
mode = "deny"

[hooks.guards.git.push_without_verify]

[hooks.guards.git.forced_branch_move]

[hooks.guards.git.discard_work]

[hooks.guards.git.stage_all]

[hooks.guards.git.kinetic_switch]

[hooks.guards.git.gate_bypass_env]
names = ["ALLOW_DIRECT_PUSH", "SKIP_GATE"]

[[hooks.guards.custom]]
name = "source-formatting"
command = ["node", ".agents/guards/source-formatting.mjs"]
targets = ["codex"]
on = "after_edit"

[hooks.checks.after_edit]
validator_glob = ".agents/skills/*/scripts/validate.ts"
command = ["node", "{validator}"]

[hooks.checks.on_stop]

[[owners]]
paths = ["services/auth"]
owner = "hub team"
note = "tell them before you land a change here"

[sessions]
state_dir = ".pmcp-state"

[sessions.registry]

[sessions.pause]

[sessions.broadcast]

[sessions.mailbox]
ttl_minutes = 1440
max_delivered = 5

[sessions.leases.lockfile]
path = "package-lock.json"
blocks = [["npm", "install"], ["npm", "ci"], ["pmcp", "git", "deliver"]]

[sessions.roles.delivery]
allow_commands = [["pmcp", "git", "deliver"], ["git", "log"], ["git", "status"]]

[git]
remote = "origin"

[git.shared_checkout]

[git.mainline]
branch = "main"

[git.mainline.gate]
command = ["npm", "test"]

[git.mainline.deliver]

[git.mainline.sync]
install = ["npm", "ci"]
install_when_changed = ["package-lock.json"]

[git.worktrees]
bootstrap = ["sh", "scripts/setup-worktree.sh"]
link_from_main = [".env"]

[git.worktrees.sync]
install_after_move = "background"
notice_paths = ["AGENTS.md", "pmcp.toml"]

[git.submodules]

[host.lease]
heavy = [["npm", "install"], ["npm", "test"]]

[logging]
level = "warn"

[ui.claude]

[permissions.claude]
ask = ["Read(.env)", "Bash(git push:*)"]

[marketplaces.team]
source = { github = "example/team-marketplace" }

[marketplaces.team.plugins]
review = { targets = ["claude", "codex"] }
```

## Native memory metadata

```sh
pmcp doctor --memory --json
pmcp doctor --memory --tool codex
```

This explicit operation reports selected runtimes' native memory configuration
and path existence. It reads no memory body, index or transcript, writes no
configuration, connects to no MCP server and makes no provider request.
Ordinary doctor output is unchanged.

The report distinguishes enabled, disabled, unknown and unsupported. Path
existence does not establish activation. Where native metadata cannot identify
a project-specific location, pathScope=base reports only the storage parent;
the project identifier is not guessed. Supported native home overrides are
respected. Codex uses its native features listing. Claude and Grok report
explicit user settings, with active session overrides and unverified project
trust left unknown. Gemini context filenames and the global GEMINI.md file
are separate from unexposed memory-tool activation. Antigravity trajectories
are not reported as a memory store. pmcp does not synchronize or inject memory.
