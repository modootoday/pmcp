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
    // Explicit main override by id or name; otherwise orchestrator/main role, then saved pref.
    pub main: Option<String>,
}

fn is_generic_slot_name(name: &str) -> bool {
    name.starts_with('s') && name.len() > 1 && name[1..].chars().all(|c| c.is_ascii_digit())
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

fn parse_branch_header(line: &str) -> Option<String> {
    let rest = line.strip_prefix("## ")?.trim();
    if rest.starts_with("No commits yet on ") {
        return Some(rest.trim_start_matches("No commits yet on ").to_string());
    }
    if rest.starts_with("HEAD (") {
        return Some("HEAD".to_string());
    }
    Some(
        rest.split("...")
            .next()
            .unwrap_or(rest)
            .split_whitespace()
            .next()
            .unwrap_or(rest)
            .to_string(),
    )
}

fn parse_shortstat(raw: &str) -> (usize, usize) {
    let mut ins = 0usize;
    let mut del = 0usize;
    for part in raw.split(',') {
        let trimmed = part.trim();
        let num = trimmed
            .split_whitespace()
            .next()
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(0);
        if trimmed.contains("insertion") {
            ins = num;
        } else if trimmed.contains("deletion") {
            del = num;
        }
    }
    (ins, del)
}

pub fn git_pills(sessions: &[SessionInfo]) -> HashMap<String, String> {
    let mut by_cwd: HashMap<String, String> = HashMap::new();
    let mut out = HashMap::new();
    for s in sessions {
        let Some(cwd) = s.cwd.as_deref().filter(|p| !p.is_empty()) else {
            continue;
        };
        let entry = by_cwd.entry(cwd.to_string()).or_insert_with(|| {
            let cmd = std::process::Command::new("git")
                .args(["-C", cwd, "status", "--porcelain", "--branch"])
                .stdin(std::process::Stdio::null())
                .output();
            match cmd {
                Ok(o) if o.status.success() => {
                    let stdout = String::from_utf8_lossy(&o.stdout);
                    let mut lines = stdout.lines();
                    let branch = lines
                        .next()
                        .and_then(parse_branch_header)
                        .unwrap_or_default();
                    let count = lines.filter(|l| !l.trim().is_empty()).count();
                    let pill = if count == 0 {
                        "clean".to_string()
                    } else {
                        let diff = std::process::Command::new("git")
                            .args(["-C", cwd, "diff", "--shortstat"])
                            .stdin(std::process::Stdio::null())
                            .output();
                        let (ins, del) = diff
                            .ok()
                            .filter(|d| d.status.success())
                            .map(|d| parse_shortstat(&String::from_utf8_lossy(&d.stdout)))
                            .unwrap_or((0, 0));
                        if ins > 0 || del > 0 {
                            format!("M{count} +{ins}/-{del}")
                        } else {
                            format!("M{count}")
                        }
                    };
                    if branch.is_empty() {
                        pill
                    } else {
                        format!("{branch}|{pill}")
                    }
                }
                _ => String::new(),
            }
        });
        if !entry.is_empty() {
            out.insert(s.id.clone(), entry.clone());
        }
    }
    out
}

pub(crate) fn pick_main_index(
    sessions: &[SessionInfo],
    explicit_main: Option<&str>,
    saved_main: Option<&str>,
) -> Option<usize> {
    if let Some(m) = explicit_main {
        return sessions.iter().position(|s| s.id == m || s.name == m);
    }
    sessions
        .iter()
        .position(|s| s.role.as_deref() == Some("orchestrator"))
        .or_else(|| {
            sessions
                .iter()
                .position(|s| s.role.as_deref() == Some("main") || s.main)
        })
        .or_else(|| {
            saved_main.and_then(|pref| {
                sessions
                    .iter()
                    .position(|s| s.alive && (s.id == pref || s.name == pref))
            })
        })
        .or((!sessions.is_empty()).then_some(0))
}

fn text(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap_or_default().to_string()
}

impl PtyHost {
    pub fn sessions(&self) -> Result<Vec<SessionInfo>, String> {
        self.sessions_with_fallback(None)
    }

    pub fn sessions_with_fallback(
        &self,
        saved_main: Option<&str>,
    ) -> Result<Vec<SessionInfo>, String> {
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
            // Request 1 tail line in the same RPC to feed the Fleet 2-line activity summary.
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
            let role = s["labels"]["pmcp.role"].as_str().map(String::from);
            out.push(SessionInfo {
                name: display_name(&raw_name, cwd.as_deref(), &id),
                runtime: text(&o, "runtime"),
                status,
                alive: o["alive"] == true,
                cols: o["size"]["cols"].as_u64().unwrap_or(80) as u16,
                rows: o["size"]["rows"].as_u64().unwrap_or(24) as u16,
                main: matches!(role.as_deref(), Some("orchestrator" | "main")),
                screen_hash: text(&o, "screen_hash"),
                dialog_kind: o["dialog_kind"].as_str().map(String::from),
                dialog_lines,
                state_since: o["state_since"].as_u64().unwrap_or(0),
                cwd,
                pid: o["pid"].as_u64().map(|n| n as u32),
                idle_ms: o["idle_ms"].as_u64().unwrap_or(0),
                last_activity,
                group: s["labels"]["pmcp.group"].as_str().map(String::from),
                role,
                git_branch: None,
                git_pill: None,
                humans: o["humans"].as_u64().map(|n| n as usize),
                viewers: o["viewers"].as_u64().map(|n| n as usize),
                state_source: o["state_source"].as_str().map(String::from),
                active_tool: o["active_tool"].as_str().map(String::from),
                waiting_reason: o["waiting_reason"].as_str().map(String::from),
                id,
            });
        }
        let chosen = pick_main_index(&out, self.main.as_deref(), saved_main);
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

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: &str, role: Option<&str>) -> SessionInfo {
        SessionInfo {
            id: id.into(),
            name: id.into(),
            runtime: "agy".into(),
            status: "idle".into(),
            alive: true,
            role: role.map(String::from),
            ..Default::default()
        }
    }

    #[test]
    fn prefers_orchestrator_then_main_then_saved_pref_then_first() {
        let list = vec![
            row("w1", Some("worker")),
            row("m1", Some("main")),
            row("orch", Some("orchestrator")),
        ];
        assert_eq!(pick_main_index(&list, None, None), Some(2));
        assert_eq!(pick_main_index(&list[..2], None, None), Some(1));
        assert_eq!(pick_main_index(&list[..1], None, Some("w1")), Some(0));
        assert_eq!(
            pick_main_index(&[row("a", None), row("b", None)], None, Some("b")),
            Some(1)
        );
        assert_eq!(
            pick_main_index(&[row("a", None), row("b", None)], None, None),
            Some(0)
        );
        assert_eq!(
            parse_branch_header("## main...origin/main"),
            Some("main".into())
        );
        assert_eq!(
            parse_shortstat(" 3 files changed, 42 insertions(+), 8 deletions(-)"),
            (42, 8)
        );
    }
}
