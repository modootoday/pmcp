# Git workflow

[Back to the overview](../README.md)

Linked worktrees, one delivery path to the mainline and main checkout sync, configured by
`[git]`. [Run several agents](sessions.md) shows how it fits with sessions; the other tables
are in the [pmcp.toml reference](project-configuration.md).

| `[git]` key | Type                  | Default                                    | Meaning                                                                                                                                                                                                                                                                                                                   |
| ----------- | --------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`   | `"auto"`, true, false | `"auto"`                                   | `auto` turns the git features on when the project is a git checkout; `false` turns all of them off.                                                                                                                                                                                                                       |
| `remote`    | string                | `origin` if present, else the first remote |                                                                                                                                                                                                                                                                                                                           |
| `mainline`  | string or table       | the remote's HEAD branch, else `main`      | A string names the branch; a table (`[git.mainline]` with `branch`) also holds gate, deliver and sync.                                                                                                                                                                                                                    |
| `umask`     | octal string          | none (the process's)                       | e.g. `"022"`. `pmcp git` commands and the session-start worktree move write checkouts under it: sync, worktree sync and create, deliver (its gate tree included) and the installs they run. Tracked files they rewrote also get their index mode back (0644, or 0755 for executables); untracked files are never touched. |

`[git.shared_checkout]` warns a session working in the main checkout of a
repository that also has linked worktrees, tracks the files it edits there,
and names leftovers not yet delivered, because they block syncing the shared main for
everyone. Keys: `enabled` (`"auto"` default, following `[git] enabled`, or a
boolean), `warn_on_session`, `track_edits`, `warn_claimants` (booleans, default
`true`), and `deny_foreign_claimants` (boolean, default `false`; when `true`,
refuses edits inside a linked worktree owned by another live session while
keeping shared-checkout notices non-blocking). Like every feature it is opt-in:
declare the table, even empty, to turn it on.

`[git.worktrees]` configures the linked worktrees `pmcp git worktree` creates:

| Key              | Type      | Default                    |
| ---------------- | --------- | -------------------------- |
| `root`           | string    | `".claude/worktrees"`      |
| `branch_prefix`  | string    | `"worktree-"`              |
| `alias_pattern`  | regex     | `"^[a-z][a-z0-9-]{1,30}$"` |
| `bootstrap`      | argv list | none                       |
| `link_from_main` | list      | `[]`                       |
| `desks`          | glob      | `"<root>/*"`               |

Each checkout is one of three kinds, derived and never declared per checkout:
**shared** is the main checkout (its `.git` is a directory), a **desk** is a
linked worktree whose path relative to the main checkout matches `desks` (by
default, the worktrees `pmcp git worktree create` makes), and every other linked
worktree is **scratch** (the gate tree, delivery replays, one made by hand).

`[git.worktrees.sync]` (opt-in) keeps each linked worktree on the mainline when moving it
loses nothing: `on_session_start` (`"fetch_and_move"` default, `"move"`,
`"off"`), `between_prompts` (`"move_if_light"` default, `"off"`: move only when
no install is needed), `install_after_move` (`"off"` default, `"background"`,
`"foreground"`), `notice_paths` (paths whose change is announced to the
session) and `after_deliver` (`"off"` default, or `"desk"`: a delivery run in a
desk then syncs that desk as `pmcp git sync` does there, holding its leases, and
the `--json` receipt reports it as `desk_sync`). Installs never block a session.
A worktree is not moved while the workspace is paused or while any lease is held
(every `[sessions.leases.<name>]`, or the implicit `lockfile` lease), and the
session is told which.

`pmcp git sync` acts by kind. In the main checkout it is the main checkout sync
described under `[git.mainline.sync]`. In a desk it brings the desk up to date
mid-session: it fetches, then fast-forwards, or uses `reset --keep` when every
commit the desk has beyond the mainline is landed there, follows clean
submodule pins and runs the install when the lockfile changed. It never rebases:
an unlanded commit, an uncommitted change to a tracked file, a pause, another
session's lease, or a git operation in progress holds the desk where it is
(exit 1, with the reason). In a scratch worktree it moves nothing (exit 2).

Both kinds check out a submodule the move adds, such as a directory split into its
own repository. When that path still holds files from before and git ignores all of
them (install or build output), they are moved out of the checkout to
`$XDG_STATE_HOME/pmcp/displaced/<project id>/<UTC time>/<path>` (`~/.local/state`
without `XDG_STATE_HOME`; the project id is the one the state directory uses, shared
by every worktree of the repository), never deleted, and the line names that
directory and says to run the install again. Nothing under the checkout or its git
dir holds them, so a scan of the tree, `git clean` or a new worktree never meets
them; remove a directory there once the install has run. A file git does not ignore
leaves the submodule unchecked, and the line names the path. Releases up to 0.25.0
kept them under the git dir in `pmcp-displaced/`; pmcp no longer writes there, and
what is there can be moved or removed by hand.

`[git.mainline.gate]`: `command` (argv; no gate when missing), `tree` (the
gate's worktree, default `<state dir>/gate/tree`; a relative path is relative to
the main checkout, like `state_dir`), `lock_wait_seconds`
(default `5400`), `lock_env` (an environment variable name), `tree_env` (an
environment variable name), `log_dir` (default `<state dir>/gate-logs`, wherever
the gate tree is) and `log_keep` (default `20`). Each gate's full output, stdout
and stderr as they streamed to the terminal, is kept in
`<log_dir>/<tip>/<UTC time>-<run>.log`, one file per gate run of that replayed
tip (the full hash), with `<log_dir>/<tip>/latest` holding the newest file's
name; a pre-push gate's output is kept the same way. pmcp names the file when
the gate starts and again if it fails, and the `--json` receipt names it for
passing and failing runs alike, so a failure can be read without running the
gate again. The newest `log_keep` tips are kept, with every run of each; older
tips' directories are removed when a new tip's is made. With `max_load` (the 1-minute load average, e.g. `6`) a
delivery that holds the lock waits until the load is below it before the gate starts,
checking every 15 seconds for up to `load_wait_seconds` (default `1800`), and then
fails without running the gate; once started, a gate is never retried.

Deliver never takes the [host lease](project-configuration.md#host-lease):
replay, gate tree preparation, hooks and the push run without it, so a land never
queues behind other sessions' builds and never holds the gate lock while it
waits for capacity. The gate puts only its test stages under `pmcp heavy
--profile gate [--weight N] -- <command>`, which queue first, in the gate lane.
When such a stage gives up (exit 75), a gate command that exits 75 makes
`pmcp git deliver` stop with "gate not run: host busy, nothing pushed, retry
later" and exit 75.

One delivery gates at a time: pmcp takes an exclusive `flock` on the file `lock`
beside the gate tree (`<dir of tree>/lock`), so another tool that takes the same
file with `flock` (a project's own landing script, say) and pmcp never gate together. With
`lock_env` set, pmcp sets that variable to `1` for the gate command and its
children, and a `pmcp git deliver` started with it already `1` runs under its
caller's lock instead of waiting for it. `tree_env` names a variable that, when
set, gives the gate tree instead of `tree`, and so moves the lock and every
`${gate_dir}/` path with it (a temporary gate for tests or a bootstrap).
While a delivery holds the lock it keeps `holder.json` beside it,
`{tip, subject, checkout, pid, startedAt}`, so a tool waiting on the same lock
can say whose gate it waits for; the file is removed on release.

A lease is `<state dir>/<name>-lease.json` unless `[sessions.leases.<name>] file`
places it elsewhere, where any tool coordinating the same paths can read and
write it; a record whose process is gone counts as free. With `events` set, each delivery that changed the leased paths
appends one line there: `{at, subject, commit, hash, installed, lease}`, where
`commit` is the delivered upstream, `hash` the leased files' hash in the main
checkout after sync, and `installed` whether sync's install ran for that hash.
The fields of every shared file are listed under
[Shared file formats](#shared-file-formats).

`[git.mainline.deliver]` enables `pmcp git deliver`, which replays commits onto
the fetched mainline, runs the gate, and pushes one delivery at a time:
`attempts` (default `3`), `refuse_direct_push` (default `true`: a hook refuses
a `git push` from any checkout of this repository that would move the mainline
on the delivery remote, so the mainline moves only through delivery. That
covers a push naming the mainline as its destination, a push with no refspec
from the mainline or a branch tracking it, `--all`, `--mirror`, wildcard
refspecs, and a push to a URL. A dry run, another branch, a tag, another
remote and a submodule's own push pass), `during_pause` (`"refuse"` default or `"allow"`),
`lease_wait_seconds` (default `3600`), `notify` (argv run after a
delivery), `gate` and `push_env`. When the project declares
[`[[owners]]`](project-configuration.md#owners), delivery first prints one line
for each owner whose paths the commits touch; it never stops the delivery.

A commit is already on the mainline when `git cherry` finds the same patch there,
or when it only moves submodule pins, each to a commit that the mainline's pin for
that path equals or contains. Containment is read in the submodule's checkout,
else in the repository git keeps for it, and without either the commit counts as
missing. Delivery skips such a commit; `pmcp git sync` and worktree sync move past
it as a landed duplicate, so another session's newer pin never makes a replay
conflict or a sync refusal.

The push of a delivery runs the repository's own hooks, so a pre-push hook that
gates as well needs one of two set-ups.

- `gate = "pre-push"` makes that hook the gate: pmcp takes the lock, replays and
  retries, runs no `[git.mainline.gate] command` (declaring one is an error),
  and pushes with `lock_env` set to `1`, so a hook that takes the same lock does
  not wait on pmcp. The push output streams to the terminal as it comes and is
  kept as the gate log, and a refused push is a failed gate.
- `gate = "command"` (the default) keeps pmcp's command as the gate.
  `push_env` (a table of variable names to strings, default `{}`) adds variables
  to the push alone in either mode, so a hook can recognise a delivery that was
  already gated and step aside.

Every delivery push also carries `PMCP_GIT_DELIVER=1`. In command mode the lock
variable reaches the push only if `push_env` names it.

`pmcp git deliver --json` prints one receipt on stdout when it ends, progress
staying on stderr: `{ok, code, delivered, upstream, attempts, replayed, gate,
leases, sync, desk_sync, reason?}`, where `delivered` is the upstream commit it pushed (or
`null`), `replayed` the tip of its last replay onto the upstream (or `null`),
`gate` is `{exit, log, logs, by}` for the last gate run (or `null`; `log` is that
run's file, `logs` the tip's directory holding every run, and `by` is
`"command"` or `"pre-push"`), `leases` the leases it took, `sync` the main
checkout's sync after the delivery (or `null` when none ran) as
`{from, to, code, reason?}`: the main checkout's HEAD before and after, the exit
code `pmcp git sync` would have, and its last warning; `desk_sync` the same for the
delivering desk's own sync (`[git.worktrees.sync] after_deliver = "desk"`); and
`reason` is the last refusal or failure. `--no-push` stops after the gate, so its
receipt has `replayed` and `gate` but `delivered`, `sync` and `desk_sync` are
`null`.
Exit codes: `0` delivered or nothing to deliver, even when the sync after it was
refused; `1` refused, a lease or the gate lock held too long, a replay
conflict, the gate failed, the push failed or it gave up after `attempts`; `2`
fetch failed or no configuration.

`[git.mainline.sync]` enables `pmcp git sync`, which moves the main checkout to
the mainline: `install` (argv), `install_when_changed` (paths; when no
`[sessions.leases]` are declared, these become an implicit `lockfile` lease),
`keep_identical_files` and `refuse_with_unlanded` (booleans, default `true`) and
`after_deliver`. With the table present, a delivery syncs the main checkout once it is
delivered, holding its leases through the install: `after_deliver = "from_main"`
(the default) does so only for a delivery run in the main checkout, `"always"`
also for one run in a linked worktree, and `"off"` never. Every refusal of
`pmcp git sync` still applies, and a refused sync leaves the delivery a success.

After a successful install, sync records the hash it installed in a stamp and
installs again only when that hash changes. By default the stamp is pmcp's own,
in its state directory. `stamp` puts it at a path another tool also reads
(`${git_dir}/name` is in the checkout's own git directory, so each worktree has
one; `~/` and absolute paths work too). `stamp_hash = "plain"` makes the hash the
sha256 of the single `install_when_changed` file's bytes, which other tools can
compute and write themselves; the default `"pmcp"` hashes every listed path with
its name. Delivery events record the same hash and whether the stamp matches it.

`[git.submodules]`: `follow = "clean_pins"` (the default when the table is
present) moves submodules to the pinned commit when they are clean; `"off"`
leaves them. Without the table submodules are not followed. A clean submodule
whose commits are all on its origin follows even when it lagged behind the old
pin, and one that lacks the pinned commit fetches its origin first: git fetches
submodule commits only when the parent's own fetch brings new commits, and a
checkout sharing its refs (the main checkout, another desk) has usually fetched
them already. A submodule with commits its origin lacks stays where it is. When
the move removes a gitlink, git leaves its checkout behind as an untracked
directory; sync removes it when its git dir is the parent's (a `.git` file), it is
clean and its HEAD is on its origin. The git dir, with its objects, branches and
stashes, stays, so a gitlink that returns checks out without a new clone.
Otherwise sync leaves it and names the reason. A
module with no fetch refspec (one cloned bare, for example) records nothing on a
plain fetch, so sync fetches its origin's branches into remote-tracking refs with
an explicit refspec and leaves the config alone; when even that fails, sync says
what its origin holds is unknown.
`shared` lists submodules other sessions also edit in the main checkout (an
app kept in its own repository, for example): those move to the new pin even with uncommitted edits, as
long as no edited or untracked file is one the pin changes. When one is, the
submodule stays on the old pin and sync names the files; pmcp never restores,
stashes or discards them.
After the move, sync lists every checkout still behind its pin. One held on
purpose (uncommitted edits, edits in a shared submodule that conflict with the pin,
or an origin it cannot read) is printed as
`<path>: held at <commit>, behind its pin <commit>: <reason>`, followed by a line
counting them, and leaves the exit code alone. One behind with none of these
reasons means git refused the move (its own message, such as a lock file left in
the git dir, is quoted on the update line; pmcp never deletes a lock): it is
printed as `<path>: at <commit>, behind its pin <commit>, with no reason to hold it`
and sync exits 1 although the parent moved. A checkout ahead of or beside its pin
holds its own work and is not counted.

`dir_to_gitlink` decides what a sync does when the move turns a tracked directory
that still holds files into a gitlink (an app split out into its own repository).
`"adopt"` (the default) moves, then checks the new submodule out, setting ignored
output aside. `"refuse"` leaves the checkout where it is, with the directory and
its files untouched, and exits 1, so a separate step can adopt it; the optional
`dir_to_gitlink_hint` is appended to the refusal to name that step. It applies to
`pmcp git sync` in the main checkout and on desks, to `pmcp git worktree sync`,
and to the sync after a delivery, which still reports the delivery as done. The
main checkout usually adopts by a different step than a desk; when
`dir_to_gitlink_main_hint` is set, its refusals (sync there and after a delivery)
name that one instead. The exit code stays 1 because the checkout did not move:
a script that runs sync must not go on as if it had.

With `push = "pins"`, `pmcp git deliver` first makes sure every submodule commit the
delivered commits pin is on that submodule's origin. A pin already on a remote branch
needs nothing. Otherwise exactly the pinned commit is pushed to the submodule's
branch (`branch` in `.gitmodules`, else `main`) as a fast-forward, never a later
commit; if that branch has moved past the pin's base, delivery stops before
anything else moves.

## Affected members

`pmcp git affected --base <ref> [--head <ref>] [--tests-only] [--json]` maps the delta
`<base>...<head>` to the workspace members it touches, so a gate checks in proportion to the
change. It prints one member directory per line, or the single line `ALL`, and names each
changed file no member reads on stderr as `unmapped, not tested: <path>`. It always exits 0
with an answer and answers `ALL` (fail closed) when the base or head does not resolve, the
base equals the head, the root manifest or lockfile does not parse, or `[git.affected]` is
absent. Paths in the table are relative to the checkout root, so `--config` may name a file
outside the checkout. Every input (membership, member manifests, tsconfig and vitest configs,
sources and the lockfile) is read from git objects at the head, and a submodule at the commit the
head pins, never from the working tree, so the checkout may move while it runs. A submodule with
no object store on the host reads as empty, as an uninitialized one would; one whose store lacks
the pinned commit answers `ALL`. What the consumer graph needs from each source file is cached
by blob id in `$XDG_CACHE_HOME/pmcp/affected-sources.json`, so a later run reads only the
sources that changed.

`[git.affected]` describes the workspace; every key is optional:

| Key                | Type                     | Default        | Meaning                                                                                                                                                                             |
| ------------------ | ------------------------ | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `members`          | `"workspaces"`           | `"workspaces"` | Members are the directories the root `package.json` `workspaces` globs (or `workspaces.packages`) match; the last matching glob decides, so `!glob` excludes.                       |
| `shared_inputs`    | globs                    | `[]`           | A changed path matching one selects `ALL`.                                                                                                                                          |
| `readers`          | table: glob to members   | `{}`           | Members that read a path outside themselves which no adapter can derive (a test reading a file by path). The path counts as mapped.                                                 |
| `derive`           | `"tsconfig"`, `"vitest"` | `[]`           | Compute readers instead of listing them: files outside every member that a member's `tsconfig*.json` extends chain (relative or through a member package) or vitest config imports. |
| `owners`           | table: glob to member    | `{}`           | Map a directory without a manifest to the member that runs it, before walking up to the nearest member.                                                                             |
| `include`          | globs, `!` excludes      | `["**"]`       | Paths that map to a member at all; a path outside `include` is neither selected nor reported.                                                                                       |
| `include_deleted`  | globs                    | `[]`           | A deleted path maps only when it matches here; deleting a file cannot break its member.                                                                                             |
| `ignore`           | globs                    | `[]`           | Paths read by no member: never selected, never reported.                                                                                                                            |
| `on_member_change` | members                  | `[]`           | Selected when a member manifest is added or removed (suites that assert something about the whole workspace).                                                                       |
| `unmapped`         | `"all"`, `"report"`      | `"all"`        | What an included path outside every member and reader does: widen to `ALL`, or only be reported.                                                                                    |
| `consumers`        | boolean                  | `false`        | Add every member that depends on a selected one (typecheck semantics). `--tests-only` prints the selection without them.                                                            |

`[git.affected.lockfile]` reads the package manager's lockfile at both revisions when it or the
root `package.json` changed, and selects the members whose resolved dependencies moved, with
their consumers. `adapter = "bun"` is the one implemented. `toolchain` lists package names (a
trailing `*` matches a prefix) every member builds with: a change to one selects `ALL`, as does a
root field outside the dependency fields and `inert_root_fields` (default `scripts`,
`description`, `version`) or a lockfile that does not parse.

A change to the root `workspaces` globs does not select `ALL` by itself: the members are listed at
both revisions, the members the globs added are selected, the ones they dropped are reported
in `--json` as `workspaceMembers` (`added`, `removed`; a dropped member is no longer one, so it
is not run), and `on_member_change` is selected when either list is not empty. A `workspaces`
value that is not a list of globs (or `{packages}` holding one) at either revision, or another
non-inert root field changing with it, still selects `ALL`. Listing `workspaces` in
`inert_root_fields` ignores the field entirely, as before, with no member comparison.

A dependency of the root `package.json` itself (a CLI the root's scripts or git hooks run)
belongs to no member, so without more the lockfile adapter selects only the members whose own
resolution of it moved. `[git.affected.root_dependencies]` (it needs `[git.affected.lockfile]`)
names the members that use each one: a key is a package name, or a prefix ending in `*`, and
its value the member directories, an empty list meaning no member is affected.

```toml
[git.affected.root_dependencies]
"@modootoday/pmcp" = ["tools/husky-hook-runner", "tools/pmcp-verify"]
"eslint-*" = []
```

Once the table is declared, every root dependency whose range changed, or whose resolved
package (or anything below it) moved in the lockfile, must be mapped: the mapped members are
selected beside the members whose resolution moved (and their consumers with
`consumers = true`), and one changed root dependency the table does not map selects `ALL`,
naming it. `--json` lists the mappings that applied in `rootDependencies`
(`name`, the `key` that matched, `members`). A name in `toolchain` still selects `ALL` first.

Consumer edges are a member's `dependencies`, `peerDependencies` and `optionalDependencies`, the
`devDependencies` its production source under `src/` imports (all of them when its
`tsconfig.json` `exclude` names no tests), the member whose tsconfig preset it extends, and
relative imports from `src/` that leave the package.

`node scripts/affected-shadow.mjs` compares this answer with a project's own selector over
recent commits in a disposable clone before a gate switches to it.

## Shared file formats

Delivery and sync coordinate through plain files, so any tool, a project's own
scripts included, can wait on, read or write the same state. These are pmcp's
formats: within a release line fields are only added, never renamed, retyped or
removed, and readers ignore fields they do not know. Times are UTC ISO 8601
strings, and JSON files are written whole through a rename.

| File                | Where                                                       | Content                                                                                                                                                                                                                                                                                     |
| ------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lock`              | beside the gate tree                                        | Empty; held with `flock -x` for the whole of one delivery's gate.                                                                                                                                                                                                                           |
| `holder.json`       | beside `lock`                                               | `{tip, subject, checkout, pid, startedAt}`: the commit being gated (full hash), its subject, the checkout delivering it, the holding process and when it took the lock. Removed by its writer before the lock is released, and only when `pid` is its own.                                  |
| gate logs           | `[git.mainline.gate] log_dir`, else `<state dir>/gate-logs` | `<tip>/<UTC time>-<run>.log` per gate run of a replayed tip (full hash), the output as it streamed; `<tip>/latest` holds the newest file's name. The newest `log_keep` tip directories are kept.                                                                                            |
| `pause.json`        | the state directory, or `[sessions] pause_file`             | `{by, reason, since}`, all strings: who paused (a session id or a name), why, and when. Present means paused, for every session but `by`; a file missing a field or not JSON reads as no pause. Removed on resume.                                                                          |
| `<name>-lease.json` | the state directory, or `[sessions.leases.<name>] file`     | `{pid, subject, since, cwd?}`. A lease whose `pid` is not alive is free; whoever takes it next replaces the file.                                                                                                                                                                           |
| lease events        | `[sessions.leases.<name>] events`                           | JSON Lines, one per delivery that changed the leased paths: `{at, subject, commit, hash, installed, lease}`, with `commit` the delivered upstream (10 characters), `hash` the leased files' hash in the main checkout after sync, and `installed` whether sync's install ran for that hash. |
| install stamp       | `[git.mainline.sync] stamp`, else pmcp's state directory    | One line: the hash last installed. With `stamp_hash = "plain"` it is the sha256 hex of the single `install_when_changed` file's bytes; with `"pmcp"`, a hash of every listed path and its name.                                                                                             |
