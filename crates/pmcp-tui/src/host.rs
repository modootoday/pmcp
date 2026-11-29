use crate::state::{Event, SessionInfo};
use pmcp_pty::UnixStream;
use pmcp_pty::client::{attach_stream, request};
use pmcp_pty::proto::{AttachReq, Request};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::mpsc::Sender;

// The pmcp-pty side of the workspace: which sessions exist, and one attach stream per shown
// session whose bytes come back as events.
pub struct PtyHost {
    pub socket: PathBuf,
    // Only sessions carrying every label, e.g. pmcp.host=<name> for one approved host.
    pub labels: BTreeMap<String, String>,
    // The main session by id or name; otherwise one labelled pmcp.role=main, else the first.
    pub main: Option<String>,
}

fn is_generic_slot_name(name: &str) -> bool {
    name.starts_with('s')
        && name.len() > 1
        && name[1..].chars().all(|c| c.is_ascii_digit())
}

fn display_name(raw_name: &str, cwd: Option<&str>, id: &str) -> String {
    let trimmed = raw_name.trim();
    if !trimmed.is_empty() && !is_generic_slot_name(trimmed) {
        return trimmed.to_string();
    }
    if let Some(base) = cwd
        .and_then(|p| Path::new(p).file_name())
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
    {
        return base.to_string();
    }
    if !trimmed.is_empty() {
        trimmed.to_string()
    } else {
        id.to_string()
    }
}

pub fn git_pills(sessions: &[SessionInfo]) -> HashMap<String, String> {
    let mut by_cwd: HashMap<String, String> = HashMap::new();
    let mut out = HashMap::new();
    for s in sessions {
        let Some(cwd) = s.cwd.as_deref().filter(|p| !p.is_empty()) else {
            continue;
        };
        let pill = by_cwd.entry(cwd.to_string()).or_insert_with(|| {
            let cmd = std::process::Command::new("git")
                .args(["-C", cwd, "status", "--porcelain"])
                .stdin(std::process::Stdio::null())
                .output();
            match cmd {
                Ok(o) if o.status.success() => {
                    let count = String::from_utf8_lossy(&o.stdout)
                        .lines()
                        .filter(|l| !l.trim().is_empty())
                        .count();
                    if count == 0 {
                        "clean".to_string()
                    } else {
                        format!("M{count}")
                    }
                }
                _ => String::new(),
            }
        });
        if !pill.is_empty() {
            out.insert(s.id.clone(), pill.clone());
        }
    }
    out
}

fn text(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap_or_default().to_string()
}

impl PtyHost {
    pub fn sessions(&self) -> Result<Vec<SessionInfo>, String> {
        let listed = request(
            &self.socket,
            &Request::List {
                labels: self.labels.clone(),
            },
        )?;
        let rows = listed["sessions"].as_array().cloned().unwrap_or_default();
        let mut out = Vec::new();
        for s in &rows {
            let id = text(s, "id");
            // Request 1 tail line in the same RPC to feed the Dock 1-line activity summary.
            let Ok(o) = request(
                &self.socket,
                &Request::Observe {
                    id: id.clone(),
                    lines: Some(1),
                },
            ) else {
                continue;
            };
            if o["ok"] != true {
                continue;
            }
            let status = text(&o, "status");
            let mut dialog_lines = Vec::new();
            if status == "dialog"
                && let Ok(detail) = request(
                    &self.socket,
                    &Request::Observe {
                        id: id.clone(),
                        lines: Some(16),
                    },
                )
                && let Some(arr) = detail["tail_lines"].as_array()
            {
                dialog_lines = arr
                    .iter()
                    .filter_map(|v| v.as_str().map(String::from))
                    .collect();
            }
            let cwd = o["cwd"]
                .as_str()
                .or_else(|| s["cwd"].as_str())
                .map(String::from);
            let raw_name = text(s, "name");
            let last_activity = o["tail_lines"]
                .as_array()
                .and_then(|arr| arr.last())
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from);
            out.push(SessionInfo {
                name: display_name(&raw_name, cwd.as_deref(), &id),
                runtime: text(&o, "runtime"),
                status,
                alive: o["alive"] == true,
                cols: o["size"]["cols"].as_u64().unwrap_or(80) as u16,
                rows: o["size"]["rows"].as_u64().unwrap_or(24) as u16,
                main: s["labels"]["pmcp.role"] == "main",
                screen_hash: text(&o, "screen_hash"),
                dialog_kind: o["dialog_kind"].as_str().map(String::from),
                dialog_lines,
                state_since: o["state_since"].as_u64().unwrap_or(0),
                cwd,
                pid: o["pid"].as_u64().map(|n| n as u32),
                idle_ms: o["idle_ms"].as_u64().unwrap_or(0),
                last_activity,
                group: s["labels"]["pmcp.group"].as_str().map(String::from),
                git_pill: None,
                id,
            });
        }
        let chosen = match &self.main {
            Some(m) => out.iter().position(|s| &s.id == m || &s.name == m),
            None => out
                .iter()
                .position(|s| s.main)
                .or((!out.is_empty()).then_some(0)),
        };
        for (i, s) in out.iter_mut().enumerate() {
            s.main = Some(i) == chosen;
        }
        Ok(out)
    }

    /// One request as JSON; a transport failure comes back as a reply with a code.
    pub fn call(&self, req: Value) -> Value {
        let parsed: Result<Request, _> = serde_json::from_value(req);
        let reply = parsed
            .map_err(|e| e.to_string())
            .and_then(|r| request(&self.socket, &r));
        reply.unwrap_or_else(
            |why| json!({ "ok": false, "code": "host_unreachable", "message": why }),
        )
    }

    /// Attaches and pumps the session's bytes into events until the stream ends. A sized attach
    /// resizes the session to the pane; only a writable one is sized.
    pub fn attach(
        &self,
        id: &str,
        serial: u64,
        read_only: bool,
        size: Option<(u16, u16)>,
        lease: Option<String>,
        tx: Sender<Event>,
    ) -> Result<UnixStream, String> {
        let req = AttachReq {
            id: id.into(),
            cols: size.map(|s| s.0),
            rows: size.map(|s| s.1),
            read_only,
            resize: Some(size.is_some()),
            lease,
        };
        let stream = attach_stream(&self.socket, req)?;
        let mut reader = stream.try_clone().map_err(|e| e.to_string())?;
        std::thread::spawn(move || {
            let mut buf = [0u8; 16 * 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let bytes = buf[..n].to_vec();
                        if tx.send(Event::Output { serial, bytes }).is_err() {
                            return;
                        }
                    }
                }
            }
            let _ = tx.send(Event::Closed { serial });
        });
        Ok(stream)
    }
}
