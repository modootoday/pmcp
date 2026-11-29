use crate::events::{Effect, Failure, Panel, Phase, SessionInfo};
use crate::state::App;
use crate::summary::{age_label, safe};
use crossterm::event::{KeyCode, KeyEvent};

const HIGH_RISK_TOKENS: &[&str] = &[
    "git push",
    "npm publish",
    "pending_deployments",
    "rm -rf",
    "pmcp.toml",
];

pub fn is_high_risk(lines: &[String]) -> bool {
    lines.iter().any(|line| {
        let lower = line.to_ascii_lowercase();
        HIGH_RISK_TOKENS.iter().any(|tok| lower.contains(tok))
    })
}

pub fn pending_dialogs(app: &App) -> Vec<&SessionInfo> {
    app.sessions
        .iter()
        .filter(|s| s.alive && s.status == "dialog")
        .collect()
}

pub fn approval_lines(app: &App, now_ms: u64) -> Vec<String> {
    let items = pending_dialogs(app);
    let mut lines = vec![format!(
        "APPROVAL QUEUE ({} pending)   [Up/Down Select | Enter Focus | Esc Close]",
        items.len()
    )];
    lines.push("-".repeat(72));
    if items.is_empty() {
        lines.push("No pending dialogs across live sessions.".into());
        lines.push(String::new());
        lines.push("Esc or q returns to the cockpit.".into());
        return lines;
    }
    let sel = app.approval_selected.min(items.len() - 1);
    for (i, s) in items.iter().enumerate() {
        let mark = if i == sel { ">" } else { " " };
        let risk = if is_high_risk(&s.dialog_lines) {
            "[HIGH RISK]"
        } else {
            "[NORMAL]   "
        };
        let kind = s.dialog_kind.as_deref().unwrap_or("dialog");
        let age = age_label(s.state_since, now_ms);
        lines.push(format!(
            "{mark} {}. {risk} {} ({}) | {} | {age}",
            i + 1,
            safe(&s.name),
            safe(&s.runtime),
            safe(kind)
        ));
    }
    lines.push("=".repeat(72));
    let active = items[sel];
    let hash_short = &active.screen_hash[..active.screen_hash.len().min(8)];
    lines.push(format!(
        "LIVE PREVIEW: {}  [screen-hash: {}]",
        safe(&active.name),
        if hash_short.is_empty() {
            "none"
        } else {
            hash_short
        }
    ));
    lines.push("-".repeat(72));
    if active.dialog_lines.is_empty() {
        lines.push("(awaiting live preview lines from pmcp-pty)".into());
    } else {
        for row in active.dialog_lines.iter().take(12) {
            lines.push(safe(row));
        }
    }
    lines.push("-".repeat(72));
    if is_high_risk(&active.dialog_lines) {
        lines.push(
            "[!] HIGH RISK requires [Enter] to focus live native pane (no quick-answer; no Approve All)"
                .into(),
        );
    } else {
        lines.push(
            "NORMAL item: [1/2/3] guarded by screen-hash match | [Enter] Focus pane | [Esc] Close"
                .into(),
        );
    }
    lines
}

impl App {
    pub(crate) fn approval_key(&mut self, k: KeyEvent) -> Vec<Effect> {
        let items: Vec<SessionInfo> = pending_dialogs(self).into_iter().cloned().collect();
        match k.code {
            KeyCode::Esc | KeyCode::Char('q') => {
                self.panel = Panel::Native;
                Vec::new()
            }
            KeyCode::Up | KeyCode::Char('k') => {
                self.approval_selected = self.approval_selected.saturating_sub(1);
                Vec::new()
            }
            KeyCode::Down | KeyCode::Char('j') => {
                if !items.is_empty() {
                    self.approval_selected = (self.approval_selected + 1).min(items.len() - 1);
                }
                Vec::new()
            }
            KeyCode::Enter => {
                if items.is_empty() {
                    self.panel = Panel::Native;
                    return Vec::new();
                }
                let idx = self.approval_selected.min(items.len() - 1);
                let target_id = items[idx].id.clone();
                self.panel = Panel::Native;
                self.focus_and_control(target_id)
            }
            KeyCode::Char(c @ ('1' | '2' | '3')) => {
                if items.is_empty() {
                    return Vec::new();
                }
                let idx = self.approval_selected.min(items.len() - 1);
                let item = &items[idx];
                if is_high_risk(&item.dialog_lines) {
                    self.failure = Some(Failure::new(
                        "approval",
                        "high_risk_native_required",
                        "HIGH RISK dialog requires Enter to focus the live native pane.",
                    ));
                    return Vec::new();
                }
                if item.screen_hash.is_empty() {
                    self.failure = Some(Failure::new(
                        "approval",
                        "screen_hash_missing",
                        "Wait for live screen-hash before quick-answering, or press Enter to focus.",
                    ));
                    return Vec::new();
                }
                if self.phase != Phase::ReadOnly {
                    self.failure = Some(Failure::new(
                        "approval",
                        "control_held",
                        "Release control (Ctrl-g r) or press Enter to focus the dialog pane.",
                    ));
                    return Vec::new();
                }
                vec![Effect::QuickAnswer {
                    id: item.id.clone(),
                    expected_hash: item.screen_hash.clone(),
                    bytes: vec![c as u8, b'\r'],
                }]
            }
            _ => Vec::new(),
        }
    }
}
