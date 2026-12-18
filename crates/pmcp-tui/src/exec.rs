use crate::control::busy;
use crate::events::{Effect, Event, Failure};
use crate::host::PtyHost;
use crate::panels::HISTORY_BYTES;
use crate::provision::{LaunchPlan, Workdir};
use crate::summary::safe;
use crate::vcs::{GitAdapter, VcsAdapter};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};

// Carries effects out against pmcp-pty and the pmcp CLI. Every blocking RPC and PTY attach runs
// off the ratatui UI thread so the screen and key loop never freeze.
const LEASE_TTL_MS: u64 = 30_000;

pub struct Mailbox {
    pub pmcp: PathBuf,
    pub config: PathBuf,
    pub actor_file: PathBuf,
}

#[derive(Default)]
struct StreamTable {
    writers: HashMap<u64, Sender<Vec<u8>>>,
    detached: HashSet<u64>,
}

pub struct Exec {
    pub host: Arc<PtyHost>,
    pub tx: Sender<Event>,
    pub mailbox: Option<Arc<Mailbox>>,
    /// Where a desk without a directory of its own starts, and where worktrees are made from.
    pub project_root: PathBuf,
    streams: Arc<Mutex<StreamTable>>,
}

fn failure(action: &str, reply: &Value) -> Failure {
    let code = reply["code"].as_str().unwrap_or("request_failed");
    let hint = reply["message"]
        .as_str()
        .unwrap_or("pmcp-pty refused the request");
    Failure::new(action, code, hint)
}

fn token() -> String {
    use std::hash::{BuildHasher, RandomState};
    let a = RandomState::new().hash_one(std::process::id());
    let b = RandomState::new().hash_one(std::time::SystemTime::now());
    format!("pmcp-tui-{a:016x}{b:016x}")
}

impl Exec {
    pub fn new(host: Arc<PtyHost>, tx: Sender<Event>, mailbox: Option<Arc<Mailbox>>) -> Exec {
        Exec {
            host,
            tx,
            mailbox,
            project_root: std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")),
            streams: Arc::new(Mutex::new(StreamTable::default())),
        }
    }

    /// Runs one effect without blocking the UI thread; false asks the caller to stop.
    pub fn run(&mut self, effect: Effect) -> bool {
        match effect {
            Effect::Quit => return false,
            Effect::Bell => {
                let mut out = std::io::stdout();
                let _ = out.write_all(b"\x07");
                let _ = out.flush();
            }
            Effect::CopyClipboard(text) => {
                let seq = crate::copy_mode::osc52_sequence(&text);
                let mut out = std::io::stdout();
                let _ = out.write_all(seq.as_bytes());
                let _ = out.flush();
            }
            Effect::SetMouse(on) => {
                let mut out = std::io::stdout();
                if on {
                    let _ = crossterm::execute!(out, crossterm::event::EnableMouseCapture);
                } else {
                    let _ = crossterm::execute!(out, crossterm::event::DisableMouseCapture);
                }
            }
            Effect::Attach {
                id,
                serial,
                read_only,
                size,
                lease,
            } => {
                let host = self.host.clone();
                let tx = self.tx.clone();
                let streams = self.streams.clone();
                std::thread::spawn(move || {
                    match host.attach(&id, serial, read_only, size, lease, tx.clone()) {
                        Ok(mut stream) => {
                            let (wtx, wrx) = mpsc::channel::<Vec<u8>>();
                            let cancelled = {
                                let mut tbl = streams.lock().unwrap_or_else(|e| e.into_inner());
                                if tbl.detached.remove(&serial) {
                                    true
                                } else {
                                    tbl.writers.insert(serial, wtx);
                                    false
                                }
                            };
                            if cancelled {
                                let _ = stream.shutdown(std::net::Shutdown::Both);
                                return;
                            }
                            if !read_only {
                                let _ = tx.send(Event::Writable { serial });
                            }
                            let tx_w = tx.clone();
                            std::thread::spawn(move || {
                                while let Ok(bytes) = wrx.recv() {
                                    if stream.write_all(&bytes).is_err() {
                                        let _ = tx_w.send(Event::Closed { serial });
                                        break;
                                    }
                                }
                                let _ = stream.shutdown(std::net::Shutdown::Both);
                            });
                        }
                        Err(why) => {
                            let f = Failure::new("attach", "attach_refused", why);
                            let e = if read_only {
                                Event::Failed(f)
                            } else {
                                Event::ControlFailed(f)
                            };
                            let _ = tx.send(e);
                        }
                    }
                });
            }
            Effect::Detach { serial } => {
                let mut tbl = self.streams.lock().unwrap_or_else(|e| e.into_inner());
                if tbl.writers.remove(&serial).is_none() {
                    tbl.detached.insert(serial);
                }
            }
            Effect::Input { serial, bytes } => {
                let broken = {
                    let tbl = self.streams.lock().unwrap_or_else(|e| e.into_inner());
                    tbl.writers
                        .get(&serial)
                        .is_some_and(|wtx| wtx.send(bytes).is_err())
                };
                if broken {
                    let _ = self.tx.send(Event::Closed { serial });
                }
            }
            other => self.background(other),
        }
        true
    }

    fn background(&self, effect: Effect) {
        let host = self.host.clone();
        let tx = self.tx.clone();
        let mailbox = self.mailbox.clone();
        let project_root = self.project_root.clone();
        std::thread::spawn(move || {
            let event = match effect {
                Effect::Acquire { id } => acquire(&host, &id),
                Effect::Renew { id, token } => {
                    let r = host.call(json!({ "op": "lease", "id": id, "token": token, "current": token, "ttl_ms": LEASE_TTL_MS }));
                    match r["ok"] == true {
                        true => return,
                        false => Event::ControlFailed(failure("renew", &r)),
                    }
                }
                Effect::Release { id, token } => {
                    let r = host.call(
                        json!({ "op": "lease", "id": id, "current": token, "release": true }),
                    );
                    match r["ok"] == true {
                        true => Event::Released,
                        false => Event::ReleaseFailed(failure("release", &r)),
                    }
                }
                Effect::ResizePty { id, cols, rows } => {
                    let r =
                        host.call(json!({ "op": "resize", "id": id, "cols": cols, "rows": rows }));
                    match r["ok"] == true {
                        true => return,
                        false => Event::Failed(failure("resize", &r)),
                    }
                }
                Effect::ReadHistory { id } => history(&host, id),
                Effect::ReadMailbox => match mailbox {
                    Some(m) => read_mailbox(&m),
                    None => Event::Mailbox(None),
                },
                Effect::AckMail { id } => ack_mail(&mailbox, &id),
                Effect::ReplyMail { id, text } => reply_mail(&mailbox, &id, &text),
                Effect::SpawnDesk { plan, show } => {
                    let vcs = GitAdapter {
                        pmcp: pmcp_bin(&mailbox),
                    };
                    spawn_desk(&host, &vcs, &project_root, &plan, show, mailbox.as_deref())
                }
                Effect::SwapProvider {
                    id,
                    name,
                    target_runtime,
                    archive,
                    model,
                } => swap_provider(
                    &host,
                    &id,
                    &name,
                    &target_runtime,
                    &archive,
                    model.as_deref(),
                ),
                Effect::Lifecycle { id, op } => lifecycle_op(&host, &id, &op),
                Effect::ReadGitDiff { id, cwd } => read_git_diff(id, &cwd),
                Effect::QuickAnswer {
                    id,
                    expected_hash,
                    bytes,
                } => quick_answer(&host, id, &expected_hash, &bytes),
                _ => return,
            };
            let _ = tx.send(event);
        });
    }
}

// Never during a turn: a person taking over mid-reply would type into whatever the agent drew.
fn acquire(host: &PtyHost, id: &str) -> Event {
    let seen = host.call(json!({ "op": "observe", "id": id, "lines": 0 }));
    if seen["ok"] != true {
        return Event::ControlFailed(failure("control", &seen));
    }
    let authoritative = matches!(
        seen["state_source"].as_str(),
        Some("hook" | "hook+screen" | "channel")
    );
    let busy_reason = if authoritative {
        (seen["status"].as_str() == Some("busy")).then_some("hook_working")
    } else {
        seen["busy"].as_str()
    };
    if let Some(f) = busy(busy_reason) {
        return Event::ControlFailed(f);
    }
    let token = token();
    let r = host.call(json!({ "op": "lease", "id": id, "token": token, "ttl_ms": LEASE_TTL_MS }));
    match r["ok"] == true {
        true => Event::Leased { token },
        false => Event::ControlFailed(failure("control", &r)),
    }
}

fn history(host: &PtyHost, id: String) -> Event {
    let mut text = String::new();
    let mut since = 0;
    loop {
        let page = host
            .call(json!({ "op": "read", "id": id, "since": since, "max_chars": HISTORY_BYTES }));
        if page["ok"] != true {
            return Event::Failed(failure("history", &page));
        }
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(page["text"].as_str().unwrap_or_default());
        if text.len() > 2 * HISTORY_BYTES {
            text.drain(..text.len() - HISTORY_BYTES);
            while !text.is_char_boundary(0) {
                text.remove(0);
            }
        }
        since = page["next"].as_u64().unwrap_or(since);
        if page["more"] != true {
            return Event::History { id, text };
        }
    }
}

// The existing mailbox CLI with an observer actor; only ids are kept, never bodies.
fn read_mailbox(m: &Mailbox) -> Event {
    let out = std::process::Command::new(&m.pmcp)
        .arg("mailbox")
        .arg("inbox")
        .arg("--config")
        .arg(&m.config)
        .arg("--actor-file")
        .arg(&m.actor_file)
        .stdin(std::process::Stdio::null())
        .output();
    let reply: Value = match out {
        Ok(o) => serde_json::from_slice(&o.stdout).unwrap_or(Value::Null),
        Err(e) => return Event::Failed(Failure::new("mailbox", "pmcp_unavailable", e.to_string())),
    };
    if reply["ok"] != true {
        let code = reply["error"]["code"].as_str().unwrap_or("mailbox_failed");
        return Event::Failed(Failure::new(
            "mailbox",
            code,
            "pmcp mailbox inbox refused; see the CLI.",
        ));
    }
    let items = reply["data"]["items"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let field = |v: &Value, k: &str| safe(v[k].as_str().unwrap_or("none"));
    let rows = items
        .iter()
        .map(|i| {
            format!(
                "{} thread={} reply={}",
                field(i, "messageId"),
                field(i, "threadId"),
                field(i, "replyToId")
            )
        })
        .collect();
    Event::Mailbox(Some(rows))
}

fn quick_answer(host: &PtyHost, id: String, expected_hash: &str, bytes: &[u8]) -> Event {
    let tok = token();
    let leased = host.call(json!({ "op": "lease", "id": id, "token": tok, "ttl_ms": 10_000 }));
    if leased["ok"] != true {
        return Event::Failed(failure("approval", &leased));
    }
    let release = || {
        host.call(json!({ "op": "lease", "id": id, "current": tok, "release": true }));
    };
    let seen = host.call(json!({ "op": "observe", "id": id, "lines": 0 }));
    let live_hash = seen["screen_hash"].as_str().unwrap_or_default();
    let live_status = seen["status"].as_str().unwrap_or_default();
    if seen["ok"] != true || live_status != "dialog" || live_hash != expected_hash {
        release();
        return Event::QuickAnswerStale { id };
    }
    let req = pmcp_pty::proto::AttachReq {
        id: id.clone(),
        cols: None,
        rows: None,
        read_only: false,
        resize: Some(false),
        lease: Some(tok.clone()),
    };
    let sent = pmcp_pty::client::attach_stream(&host.socket, req).and_then(|mut stream| {
        stream.write_all(bytes).map_err(|e| e.to_string())?;
        let _ = stream.shutdown(std::net::Shutdown::Both);
        Ok(())
    });
    release();
    match sent {
        Ok(()) => Event::QuickAnswerDone { id },
        Err(why) => Event::Failed(Failure::new("approval", "quick_answer_failed", why)),
    }
}

fn pmcp_bin(mailbox: &Option<Arc<Mailbox>>) -> PathBuf {
    if let Some(m) = mailbox {
        return m.pmcp.clone();
    }
    std::env::var_os("PMCP_BIN").map_or_else(|| PathBuf::from("pmcp"), PathBuf::from)
}

fn ack_mail(mailbox: &Option<Arc<Mailbox>>, id: &str) -> Event {
    let bin = pmcp_bin(mailbox);
    let out = std::process::Command::new(bin)
        .args(["sessions", "ack", id])
        .stdin(std::process::Stdio::null())
        .output();
    match out {
        Ok(o) if o.status.success() => Event::OpNotice(format!("ACKed message {}", safe(id))),
        Ok(o) => Event::Failed(Failure::new(
            "mailbox",
            "ack_failed",
            String::from_utf8_lossy(&o.stderr).trim().to_string(),
        )),
        Err(e) => Event::Failed(Failure::new("mailbox", "pmcp_unavailable", e.to_string())),
    }
}

fn reply_mail(mailbox: &Option<Arc<Mailbox>>, id: &str, text: &str) -> Event {
    let bin = pmcp_bin(mailbox);
    let out = std::process::Command::new(bin)
        .args(["sessions", "reply", id, "--wake", text])
        .stdin(std::process::Stdio::null())
        .output();
    match out {
        Ok(o) if o.status.success() => Event::OpNotice(format!("Replied (--wake) to {}", safe(id))),
        Ok(o) => Event::Failed(Failure::new(
            "mailbox",
            "reply_failed",
            String::from_utf8_lossy(&o.stderr).trim().to_string(),
        )),
        Err(e) => Event::Failed(Failure::new("mailbox", "pmcp_unavailable", e.to_string())),
    }
}

fn scratch_dir(name: &str) -> Result<PathBuf, String> {
    let tail = token();
    let dir = std::env::temp_dir().join(format!("pmcp-desk-{name}-{}", &tail[tail.len() - 8..]));
    std::fs::create_dir(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    Ok(dir)
}

// The directory comes first and the launch second, so a failed worktree never leaves a session.
fn desk_dir(vcs: &dyn VcsAdapter, root: &Path, plan: &LaunchPlan) -> Result<PathBuf, String> {
    match &plan.workdir {
        Workdir::ProviderWorktree => Ok(root.to_path_buf()),
        Workdir::AdapterWorktree => vcs.create_worktree(root, &plan.name),
        Workdir::Existing(dir) if dir.is_dir() => Ok(dir.clone()),
        Workdir::Existing(dir) => Err(format!("{} is not a directory", dir.display())),
        Workdir::Scratch => scratch_dir(&plan.name),
    }
}

fn push_unique_dir(roots: &mut Vec<String>, candidate: &Path, follow_symlinks: bool) {
    let ok = if follow_symlinks {
        candidate.is_dir()
    } else {
        std::fs::symlink_metadata(candidate).is_ok_and(|md| md.file_type().is_dir())
    };
    if !ok {
        return;
    }
    let resolved = std::fs::canonicalize(candidate).unwrap_or_else(|_| candidate.to_path_buf());
    let text = resolved.to_string_lossy().into_owned();
    if !roots.contains(&text) {
        roots.push(text);
    }
}

fn sessions_state_dir(config: &Path) -> Option<PathBuf> {
    let raw = std::fs::read_to_string(config).ok()?;
    let mut in_sessions = false;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            in_sessions = trimmed == "[sessions]";
            continue;
        }
        if !in_sessions {
            continue;
        }
        if let Some((key, val)) = trimmed.split_once('=')
            && key.trim() == "state_dir"
        {
            let cleaned = val
                .split('#')
                .next()
                .unwrap_or("")
                .trim()
                .trim_matches('"')
                .trim_matches('\'');
            if !cleaned.is_empty() && !cleaned.starts_with('$') && !cleaned.starts_with('~') {
                let path = Path::new(cleaned);
                return Some(if path.is_absolute() {
                    path.to_path_buf()
                } else {
                    config.parent().unwrap_or_else(|| Path::new(".")).join(path)
                });
            }
        }
    }
    None
}

// Codex's workspace-write sandbox blocks writes outside cwd unless listed in writable_roots.
pub(crate) fn codex_writable_roots(dir: &Path, mailbox: Option<&Mailbox>) -> Vec<String> {
    let mut roots = Vec::new();
    let canon_dir = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    if let Ok(out) = std::process::Command::new("git")
        .args(["-C"])
        .arg(dir)
        .args(["rev-parse", "--path-format=absolute", "--git-common-dir"])
        .stdin(std::process::Stdio::null())
        .output()
        && out.status.success()
    {
        let common = PathBuf::from(String::from_utf8_lossy(&out.stdout).trim());
        if !common.as_os_str().is_empty() {
            let canon_common = std::fs::canonicalize(&common).unwrap_or_else(|_| common.clone());
            if !canon_common.starts_with(&canon_dir) {
                push_unique_dir(&mut roots, &canon_common, true);
            }
        }
    }
    if let Some(m) = mailbox {
        let mut state_candidates = Vec::new();
        if let Some(p) = m.actor_file.parent() {
            state_candidates.push(p.to_path_buf());
            if let Some(gp) = p.parent() {
                state_candidates.push(gp.to_path_buf());
            }
        }
        if let Some(sd) = sessions_state_dir(&m.config) {
            state_candidates.push(sd);
        }
        for state in state_candidates {
            push_unique_dir(&mut roots, &state.join("messages"), false);
            push_unique_dir(&mut roots, &state.join("inbox"), false);
        }
    }
    roots
}

fn spawn_desk(
    host: &PtyHost,
    vcs: &dyn VcsAdapter,
    root: &Path,
    plan: &LaunchPlan,
    show: bool,
    mailbox: Option<&Mailbox>,
) -> Event {
    let dir = match desk_dir(vcs, root, plan) {
        Ok(dir) => dir,
        Err(why) => return Event::Failed(Failure::new("spawn", "workdir_failed", safe(&why))),
    };
    let mut req = json!({
        "op": "spawn",
        "name": plan.name,
        "argv": plan.argv,
        "cwd": dir.to_string_lossy(),
        "cols": 120,
        "rows": 40,
        "labels": plan.labels,
    });
    // A runtime with a profile gets its delivery channel, so a turn can reach it later.
    if let Some(profile) = &plan.profile {
        req["profile"] = json!(profile);
        req["delivery_setup"] = json!(true);
    }
    if plan.runtime == "codex" {
        let roots = codex_writable_roots(&dir, mailbox);
        if !roots.is_empty() {
            req["codex_writable_roots"] = json!(roots);
        }
    }
    let reply = host.call(req);
    if reply["ok"] != true {
        return Event::Failed(failure("spawn", &reply));
    }
    Event::Spawned {
        id: reply["id"].as_str().unwrap_or_default().to_string(),
        notice: format!(
            "Spawned {} ({}) in {}, read-only",
            safe(&plan.name),
            safe(&plan.runtime),
            safe(&dir.to_string_lossy())
        ),
        show,
    }
}

fn swap_provider(
    host: &PtyHost,
    id: &str,
    name: &str,
    target_runtime: &str,
    archive: &str,
    model: Option<&str>,
) -> Event {
    let bin = pmcp_bin(&None);
    let mut cmd = std::process::Command::new(bin);
    cmd.args([
        "harness",
        "history",
        "swap",
        id,
        target_runtime,
        archive,
        &host.socket.to_string_lossy(),
    ]);
    if let Some(m) = model {
        cmd.arg(m);
    }
    cmd.args(["--name", name, "--detach"]);
    let out = cmd.stdin(std::process::Stdio::null()).output();
    match out {
        Ok(o) if o.status.success() => Event::OpNotice(format!(
            "Swapped {} -> {}",
            safe(name),
            safe(target_runtime)
        )),
        Ok(o) => {
            let err = String::from_utf8_lossy(&o.stderr).trim().to_string();
            let msg = if err.is_empty() {
                String::from_utf8_lossy(&o.stdout).trim().to_string()
            } else {
                err
            };
            Event::Failed(Failure::new("swap", "swap_failed", safe(&msg)))
        }
        Err(e) => Event::Failed(Failure::new("swap", "pmcp_unavailable", e.to_string())),
    }
}

fn lifecycle_op(host: &PtyHost, id: &str, op: &str) -> Event {
    let req = match op {
        "kill" => json!({ "op": "kill", "id": id, "signal": "TERM" }),
        _ => json!({ "op": op, "id": id }),
    };
    let reply = host.call(req);
    if reply["ok"] == true {
        Event::OpNotice(format!("Lifecycle {op} succeeded on {}", safe(id)))
    } else {
        Event::Failed(failure("lifecycle", &reply))
    }
}

fn read_git_diff(id: String, cwd: &str) -> Event {
    let mut lines = vec![format!(
        "INLINE GIT DIFF: {} ({}) [Up/Down scroll | Esc/q close]",
        safe(&id),
        safe(cwd)
    )];
    let stat = std::process::Command::new("git")
        .args(["-C", cwd, "diff", "--stat"])
        .stdin(std::process::Stdio::null())
        .output();
    if let Ok(o) = stat {
        let txt = String::from_utf8_lossy(&o.stdout);
        if !txt.trim().is_empty() {
            lines.extend(txt.lines().map(safe));
            lines.push("─".repeat(40));
        }
    }
    let diff = std::process::Command::new("git")
        .args(["-C", cwd, "diff"])
        .stdin(std::process::Stdio::null())
        .output();
    match diff {
        Ok(o) if o.status.success() => {
            let txt = String::from_utf8_lossy(&o.stdout);
            if txt.trim().is_empty() && lines.len() == 1 {
                lines.push("(clean working tree — no unstaged diff)".into());
            } else {
                for l in txt.lines().take(2000) {
                    lines.push(safe(l));
                }
            }
            Event::GitDiff { id, lines }
        }
        Ok(o) => Event::Failed(Failure::new(
            "diff",
            "git_diff_failed",
            safe(&String::from_utf8_lossy(&o.stderr)),
        )),
        Err(e) => Event::Failed(Failure::new("diff", "git_unavailable", e.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git_ok(dir: &Path, args: &[&str]) {
        let st = std::process::Command::new("git")
            .current_dir(dir)
            .args(args)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_AUTHOR_NAME", "Tester")
            .env("GIT_AUTHOR_EMAIL", "tester@example.com")
            .env("GIT_COMMITTER_NAME", "Tester")
            .env("GIT_COMMITTER_EMAIL", "tester@example.com")
            .status()
            .expect("run git");
        assert!(st.success(), "git {args:?} failed");
    }

    #[test]
    fn codex_writable_roots_collects_linked_common_dir_and_mailbox_dirs() {
        let base = std::env::temp_dir().join(format!("pmcp-tui-roots-{}", token()));
        let main = base.join("main");
        let wt = base.join("desk-a");
        let state = base.join("state");
        std::fs::create_dir_all(&main).unwrap();
        std::fs::create_dir_all(state.join("messages")).unwrap();
        std::fs::create_dir_all(state.join("inbox")).unwrap();
        let cfg = base.join("pmcp.toml");
        std::fs::write(&cfg, "[sessions]\nstate_dir = \"state\"\n").unwrap();

        git_ok(&main, &["init", "-q", "-b", "main"]);
        std::fs::write(main.join("a.txt"), "hi\n").unwrap();
        git_ok(&main, &["add", "a.txt"]);
        git_ok(&main, &["commit", "-q", "-m", "init"]);
        git_ok(
            &main,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "desk-a",
                wt.to_str().unwrap(),
            ],
        );

        let mb = Mailbox {
            pmcp: PathBuf::from("pmcp"),
            config: cfg,
            actor_file: state.join("actor.json"),
        };
        let roots = codex_writable_roots(&wt, Some(&mb));
        let common = std::fs::canonicalize(main.join(".git")).unwrap();
        let messages = std::fs::canonicalize(state.join("messages")).unwrap();
        let inbox = std::fs::canonicalize(state.join("inbox")).unwrap();
        assert!(
            roots.contains(&common.to_string_lossy().into_owned()),
            "{roots:?}"
        );
        assert!(
            roots.contains(&messages.to_string_lossy().into_owned()),
            "{roots:?}"
        );
        assert!(
            roots.contains(&inbox.to_string_lossy().into_owned()),
            "{roots:?}"
        );
        assert_eq!(roots.len(), 3, "duplicates must be suppressed: {roots:?}");

        let _ = std::fs::remove_dir_all(&base);
    }
}
