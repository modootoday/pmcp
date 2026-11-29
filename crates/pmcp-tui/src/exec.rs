use crate::control::busy;
use crate::events::{Effect, Event, Failure};
use crate::host::PtyHost;
use crate::panels::HISTORY_BYTES;
use crate::summary::safe;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::PathBuf;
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
    if let Some(f) = busy(seen["busy"].as_str()) {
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
