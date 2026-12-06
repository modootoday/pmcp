# Run several agents in one repository

[Back to the overview](../README.md)

Two agents editing one checkout overwrite each other, push half-finished work or reinstall
dependencies under each other's feet. pmcp lets every agent session in a repository see the
others, and gives you the controls to coordinate them: a session list, a pause, broadcasts,
addressed messages, leases on shared files, linked worktrees and one delivery path to the
mainline. Every part is opt-in through `pmcp.toml`; the keys are in the
[pmcp.toml reference](project-configuration.md#sessions).

## See who is working

```sh
pmcp sessions status
```

It lists each live session (id, runtime, checkout and current tool), the pause, current
broadcasts, held leases, and files edited but not yet delivered in the shared checkout.
`pmcp status` adds projection drift and worktree ahead and behind counts.

## Pause and broadcast

These are your controls; an agent reports the need for them and leaves the decision to you.

```sh
pmcp sessions pause "release freeze"
pmcp sessions resume
pmcp sessions broadcast "main moved; sync your worktree before delivering"
pmcp sessions unbroadcast
pmcp sessions sweep   # drop records whose process is gone
```

While paused, every other session's edits and mutating commands are refused; reading and
planning continue. A broadcast reaches each running session once, as context. `--by <name>`
names who pauses or broadcasts; that session is exempt. Without it a broadcast is signed by
the agent session it runs in, or by `operator` from your own terminal.

Pause and resume are [operator verbs](project-configuration.md#the-operator): pmcp runs them
only from your terminal (or with your operator token), refuses them inside an agent session
with a line telling the agent to ask you, and the `pmcp.operator_verbs` guard refuses them in
the agent's runtime before they start. The same holds for `pmcp heavy --now`,
`pmcp heavy promote --now`, `pmcp heavy cancel --force` on another session's job and
`pmcp git deliver --during-pause`.

## Send a message to one session

With `[sessions.mailbox]` declared, address a session by id, alias, role or linked worktree:

```sh
pmcp sessions send --to alias:reviewer --subject review "Please check the config change"
pmcp sessions send --to worktree:.claude/worktrees/docs "Rebase onto main"
pmcp sessions inbox
pmcp sessions sent
```

A message to named recipients also starts a turn in each idle one through Claude Code's
inbox, opencode's server, or pmcp-pty; `--no-wake` leaves it for the recipient's next event,
and a message to `all` wakes only with `--wake`. A recipient mid-turn is not interrupted.
`--to` also takes the short id `pmcp sessions status` prints. `pmcp sessions sent` shows,
for each message you sent, whether each recipient has it queued, deferred, held, refused, woken, delivered or
acknowledged, and `pmcp sessions status` shows each session's unread and unacknowledged
mail with the age of the oldest. A direct message a recipient has still not been shown
after five minutes wakes it once more, and after thirty minutes you and the `orchestrator`
role get one notice naming that recipient (`rewake_after`, `escalate_after` and `escalate_to`
under [`[sessions.mailbox]`](project-configuration.md#sessions)). A Codex session opened with `pmcp harness history wake-open` uses
a private pmcp-pty Codex queue. Address it by desk path to keep the same destination
across a runtime switch. This mailbox is for sessions of one repository; the [local mailbox](mailbox.md)
serves actors with their own credentials.

A message stays in `pmcp sessions inbox` until the recipient runs `pmcp sessions ack <id>`;
a delivery to the session's context does not acknowledge it. Once acknowledged it leaves the
plain inbox, which then ends with a count of what was read in the last 24 hours and points
to `--history`. `pmcp sessions inbox --sent` shows the sender, under each message, which
inbox keys it was delivered to and which acknowledged it, with the time of each. A session
working inside a submodule of its linked worktree still receives mail for that worktree's
alias and shares its acknowledgements.

## Switch providers in a managed history session

Import a local transcript once, then use the session ID printed by import. Each
switch saves the complete checkpoint as private JSONL before invoking the
target provider. PMCP preserves the session ID and desk across Codex, Claude,
Gemini, Grok and Antigravity.

```sh
pmcp harness history import codex session.jsonl continuity.sqlite .
pmcp harness history switch continuity.sqlite codex:SESSION_ID claude "Summarize the remaining work"
pmcp harness history status continuity.sqlite codex:SESSION_ID
```

The switch command runs a headless turn. It sends a bounded selection of
historical events to the selected provider and keeps the full record locally
in `continuity.sqlite.checkpoints/`. To continue interactively from a saved
checkpoint, use `pmcp harness history open <runtime> <archive>`. A running
terminal and turns made outside the managed history command are independent of
this journal. For an uncertain provider start, status shows the pending
attempt and the source remains active in the journal. After checking that
the target did not start, clear the intent with
`pmcp harness history cancel-switch <database> <session-id> <attempt-id> confirmed-not-started`.

## Keep agents out of each other's way

- **Leases.** `[sessions.leases.<name>]` names a file two sessions must not change at once,
  such as a lockfile. While a delivery that touches it is in progress, the listed commands
  wait.
- **Linked worktrees.** `pmcp git worktree create <alias>` gives each agent its own checkout;
  an edit left in the shared main checkout blocks syncing it for everyone.
- **One delivery path.** With `[git.mainline.deliver]`, `pmcp git deliver` replays, tests and
  pushes one delivery at a time, and a direct `git push` is refused.

The [Git workflow](git-workflow.md) page covers worktrees, delivery
and sync. Agents learn the same rules from the pmcp-sessions-and-git skill in the pmcp plugin.
