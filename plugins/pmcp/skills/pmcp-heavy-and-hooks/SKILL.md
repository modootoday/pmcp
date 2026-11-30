---
name: pmcp-heavy-and-hooks
description: Run builds, tests and installs through pmcp heavy so a host shared by several agent sessions is not overloaded, wait with pmcp wait instead of a polling loop, and explain or rehearse a hook refusal with pmcp hooks. Use when a command is slow or memory-hungry, when a hook says a command is heavy or the host is busy, when a run exits 75, when you are about to write a sleep or pgrep loop, or when you need to know why a hook refused a call. Not for coordinating with other sessions (pause, broadcast, deliver) or for writing pmcp.toml.
metadata:
  tier: open
  level: L2
  domain: agent-workflow
  install: optional
  keywords: "pmcp, heavy, lease, queue, lane, exit 75, wait, polling, hooks, guard, refusal, simulate"
  requires-bin: "pmcp"
---

# Heavy work, waiting and hook refusals under pmcp

A host that runs several agent sessions has room for few builds at once. pmcp queues heavy
commands, and its hooks refuse the spellings that go around the queue. Follow the refusal's
own text first; this page covers what it usually asks for.

## Run a heavy command

```sh
pmcp heavy -- npm test
pmcp heavy --label "typecheck api" -- npm run typecheck
```

The command starts when the host has room and runs with your terminal's streams; its exit
code is the command's own. Which commands count as heavy is the project's choice
(`[host.lease]` in `pmcp.toml`); when a hook names one, rerun it in this form unchanged.

- Exit **75** means nothing ran: the wait limit passed. It is neither a pass nor a failure
  of the command. Run it again later; do not report a result.
- Output that is only waiting lines is also not a result.
- `--now --reason <text>` runs outside the queue. It is for an emergency the user named;
  never use it to save time.

## Do something else while it runs

```sh
pmcp heavy submit --label "full test" -- npm test    # prints a ticket
pmcp heavy wait <ticket> --timeout 1800
pmcp heavy result <ticket> --log --tail 80
```

`pmcp heavy queue` lists queued and running jobs by lane, and `pmcp heavy status` shows who
holds the host and the readings that keep others waiting. Group checks into few runs: one
run of three checks waits once, three runs wait three times.

## Wait without a loop

```sh
pmcp wait --pid 4242
pmcp wait --until gone:/tmp/build.lock --until load-below:6 --timeout 900
```

Conditions are `exists:<path>`, `gone:<path>`, `load-below:<n>` and `no-process:<text>`; all
given must hold. It exits 75 on the timeout. Use it wherever you would write `sleep` in a
loop or `until ! pgrep -f ...`: a loop that searches process command lines finds its own
command line and never ends, which `no-process:` avoids.

## Explain a refusal

A refusal names its guard, such as `shell.heredoc` or `git.stage_all`.

```sh
pmcp hooks list --runtime claude                  # which policies run on which event
pmcp hooks test --runtime claude --event before_tool --command "git add -A"
pmcp hooks report --since 2h                      # what the guards did lately
pmcp logs                                         # the project's log, with filters
```

`pmcp hooks test` classifies the command and never executes it, so it is the way to check a
spelling before running it. Do not test a guard by running the real command a second way,
and do not commit, push or edit to see whether a hook lets it through.

## What not to do

- Do not run the refused heavy command with another spelling, a wrapper script or a
  different shell to avoid the queue.
- Do not cancel, promote or reprioritise another session's job; `pmcp heavy cancel`,
  `promote` and `priority` are for your own jobs or the user's word, and they are logged.
- Do not change `[host.lease]` or a guard's settings to get past a refusal. Report the
  refusal and its reason to the user.
