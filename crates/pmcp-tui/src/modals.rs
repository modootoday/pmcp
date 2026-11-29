use crate::events::SessionInfo;
use crate::keys::Action;
use crate::summary::safe;
use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PaletteEntry {
    Session { id: String, label: String },
    Command { action: Action, label: String },
}

#[derive(Debug, PartialEq, Eq)]
pub enum PaletteOutcome {
    Stay,
    Close,
    FocusSession(String),
    RunAction(Action),
}

pub struct PaletteModal {
    pub query: String,
    pub selected: usize,
}

impl PaletteModal {
    pub fn open() -> PaletteModal {
        PaletteModal {
            query: String::new(),
            selected: 0,
        }
    }

    pub fn entries(&self, sessions: &[SessionInfo]) -> Vec<PaletteEntry> {
        let q = self.query.to_lowercase();
        let mut out = Vec::new();
        for s in sessions {
            let role = if s.main { "MAIN" } else { "WORKER" };
            let state = if s.alive { s.status.as_str() } else { "DEAD" };
            let label = format!(
                "[{role}] {} ({}) [{state}]",
                safe(&s.name),
                safe(&s.runtime)
            );
            if q.is_empty()
                || label.to_lowercase().contains(&q)
                || s.id.to_lowercase().contains(&q)
            {
                out.push(PaletteEntry::Session {
                    id: s.id.clone(),
                    label,
                });
            }
        }
        let commands = [
            (Action::ApprovalQueue, "action: Approval Queue (Alt+a / Ctrl-g a)"),
            (Action::CopyMode, "action: Copy Mode & Search (Ctrl-g [)"),
            (Action::SplitVertical, "action: Dual-Pane Vertical (Ctrl-g v)"),
            (Action::SplitHorizontal, "action: Dual-Pane Horizontal (Ctrl-g -)"),
            (Action::ToggleZoom, "action: Zoom Focused Pane (Ctrl-g z)"),
            (Action::ToggleWall, "action: 2x2 Fleet Wall (Ctrl-g f)"),
            (Action::SpawnModal, "action: Spawn New Worker (Ctrl-g n)"),
            (Action::SwapModal, "action: Swap Provider (Ctrl-g s)"),
            (Action::LifecycleMenu, "action: Worker Lifecycle Menu (Ctrl-g x)"),
            (Action::GitDiff, "action: Inline Git Diff Review (Ctrl-g D)"),
            (Action::SystemMonitor, "action: System & Fleet Monitor (F2 / Ctrl-g i)"),
            (Action::ToggleIdleBucket, "action: Toggle IDLE Dock Bucket (Ctrl-g I)"),
            (Action::CycleGroupBy, "action: Cycle Dock Grouping status/team/runtime (Ctrl-g G)"),
            (Action::CycleTheme, "action: Cycle Theme (Ctrl-g T)"),
            (Action::Mailbox, "action: Interactive Mailbox (Ctrl-g b)"),
            (Action::FitWidth, "action: Fit Session Width to Pane (Ctrl-g R)"),
            (Action::ToggleMouse, "action: Toggle Mouse Capture (Ctrl-g t)"),
            (Action::Detach, "action: Detach TUI (Ctrl-g d)"),
        ];
        for (action, label) in commands {
            if q.is_empty() || label.to_lowercase().contains(&q) {
                out.push(PaletteEntry::Command {
                    action,
                    label: label.to_string(),
                });
            }
        }
        out
    }

    pub fn handle_key(&mut self, k: KeyEvent, sessions: &[SessionInfo]) -> PaletteOutcome {
        let items = self.entries(sessions);
        match k.code {
            KeyCode::Esc => PaletteOutcome::Close,
            KeyCode::Up => {
                self.selected = self.selected.saturating_sub(1);
                PaletteOutcome::Stay
            }
            KeyCode::Down => {
                if !items.is_empty() {
                    self.selected = (self.selected + 1).min(items.len() - 1);
                }
                PaletteOutcome::Stay
            }
            KeyCode::Backspace => {
                self.query.pop();
                self.selected = 0;
                PaletteOutcome::Stay
            }
            KeyCode::Enter => match items.get(self.selected) {
                Some(PaletteEntry::Session { id, .. }) => PaletteOutcome::FocusSession(id.clone()),
                Some(PaletteEntry::Command { action, .. }) => PaletteOutcome::RunAction(*action),
                None => PaletteOutcome::Close,
            },
            KeyCode::Char(c) if !k.modifiers.contains(KeyModifiers::CONTROL) => {
                self.query.push(c);
                self.selected = 0;
                PaletteOutcome::Stay
            }
            _ => PaletteOutcome::Stay,
        }
    }

    pub fn render_lines(&self, sessions: &[SessionInfo], max_rows: usize) -> Vec<Line<'static>> {
        let items = self.entries(sessions);
        let sel = self.selected.min(items.len().saturating_sub(1));
        let mut lines = vec![
            Line::from(Span::styled(
                format!("COMMAND PALETTE & SWITCHER > {}_", self.query),
                Style::default()
                    .fg(Color::Black)
                    .bg(Color::Cyan)
                    .add_modifier(Modifier::BOLD),
            )),
            Line::from(Span::styled(
                "Up/Down select | Enter run/focus | Esc close",
                Style::default().fg(Color::DarkGray),
            )),
        ];
        let cap = max_rows.saturating_sub(2).max(1);
        let start = if sel >= cap { sel + 1 - cap } else { 0 };
        let end = (start + cap).min(items.len());
        if items.is_empty() {
            lines.push(Line::from("  (no matching sessions or commands)"));
        } else {
            for (idx, item) in items[start..end].iter().enumerate() {
                let abs = start + idx;
                let marker = if abs == sel { "> " } else { "  " };
                let text = match item {
                    PaletteEntry::Session { label, .. } | PaletteEntry::Command { label, .. } => {
                        format!("{marker}{label}")
                    }
                };
                let style = if abs == sel {
                    Style::default()
                        .fg(Color::Yellow)
                        .add_modifier(Modifier::BOLD)
                } else {
                    Style::default()
                };
                lines.push(Line::from(Span::styled(text, style)));
            }
        }
        lines
    }
}

pub const SWAP_RUNTIMES: &[(&str, &str)] = &[
    ("antigravity", "agy"),
    ("claude", "Claude Code"),
    ("codex", "Codex CLI"),
];

#[derive(Debug, PartialEq, Eq)]
pub enum SwapOutcome {
    Stay,
    Close,
    Submit {
        id: String,
        name: String,
        target_runtime: String,
        archive: String,
        model: Option<String>,
    },
}

pub struct SwapModal {
    pub id: String,
    pub name: String,
    pub current_runtime: String,
    pub runtime_idx: usize,
    pub archive: String,
    pub model: String,
    pub field: usize,
    pub hint: Option<String>,
}

impl SwapModal {
    pub fn open(info: &SessionInfo) -> SwapModal {
        SwapModal {
            id: info.id.clone(),
            name: info.name.clone(),
            current_runtime: info.runtime.clone(),
            runtime_idx: 0,
            archive: String::new(),
            model: String::new(),
            field: 0,
            hint: None,
        }
    }

    pub fn handle_key(&mut self, k: KeyEvent) -> SwapOutcome {
        self.hint = None;
        match k.code {
            KeyCode::Esc => SwapOutcome::Close,
            KeyCode::Tab => {
                self.field = (self.field + 1) % 3;
                SwapOutcome::Stay
            }
            KeyCode::Enter => {
                let archive = self.archive.trim().to_string();
                if archive.is_empty() {
                    self.hint = Some(
                        "Archive path required (from pmcp harness history archive)".to_string(),
                    );
                    self.field = 1;
                    return SwapOutcome::Stay;
                }
                let target_runtime = SWAP_RUNTIMES[self.runtime_idx].0.to_string();
                let model = (!self.model.trim().is_empty()).then(|| self.model.trim().to_string());
                SwapOutcome::Submit {
                    id: self.id.clone(),
                    name: self.name.clone(),
                    target_runtime,
                    archive,
                    model,
                }
            }
            _ if self.field == 1 => {
                match k.code {
                    KeyCode::Backspace => {
                        self.archive.pop();
                    }
                    KeyCode::Char(c) if !k.modifiers.contains(KeyModifiers::CONTROL) => {
                        self.archive.push(c);
                    }
                    _ => {}
                }
                SwapOutcome::Stay
            }
            _ if self.field == 2 => {
                match k.code {
                    KeyCode::Backspace => {
                        self.model.pop();
                    }
                    KeyCode::Char(c) if !k.modifiers.contains(KeyModifiers::CONTROL) => {
                        self.model.push(c);
                    }
                    _ => {}
                }
                SwapOutcome::Stay
            }
            KeyCode::Up | KeyCode::Char('k') => {
                self.runtime_idx = self.runtime_idx.saturating_sub(1);
                SwapOutcome::Stay
            }
            KeyCode::Down | KeyCode::Char('j') => {
                self.runtime_idx = (self.runtime_idx + 1).min(SWAP_RUNTIMES.len() - 1);
                SwapOutcome::Stay
            }
            KeyCode::Char(c @ '1'..='3') => {
                self.runtime_idx = (c as usize) - ('1' as usize);
                SwapOutcome::Stay
            }
            _ => SwapOutcome::Stay,
        }
    }

    pub fn render_lines(&self) -> Vec<Line<'static>> {
        let mut lines = vec![
            Line::from(Span::styled(
                format!(
                    "SWAP PROVIDER: {} (current: {})",
                    safe(&self.name),
                    safe(&self.current_runtime)
                ),
                Style::default()
                    .fg(Color::Black)
                    .bg(Color::Yellow)
                    .add_modifier(Modifier::BOLD),
            )),
            Line::from("Target runtime (Up/Down or 1-3, Tab next field):"),
        ];
        for (i, (id, desc)) in SWAP_RUNTIMES.iter().enumerate() {
            let mark = if i == self.runtime_idx { "(*)" } else { "( )" };
            let style = if i == self.runtime_idx && self.field == 0 {
                Style::default()
                    .fg(Color::Cyan)
                    .add_modifier(Modifier::BOLD)
            } else {
                Style::default()
            };
            lines.push(Line::from(Span::styled(
                format!("  {}. {mark} {id} ({desc})", i + 1),
                style,
            )));
        }
        let archive_label = if self.archive.is_empty() && self.field != 1 {
            "(required archive path)".to_string()
        } else {
            format!("{}{}", self.archive, if self.field == 1 { "_" } else { "" })
        };
        let model_label = if self.model.is_empty() && self.field != 2 {
            "(default)".to_string()
        } else {
            format!("{}{}", self.model, if self.field == 2 { "_" } else { "" })
        };
        lines.push(Line::from(""));
        lines.push(Line::from(format!(
            "{} Archive: [{archive_label}]",
            if self.field == 1 { ">" } else { " " }
        )));
        lines.push(Line::from(format!(
            "{} Model  : [{model_label}]",
            if self.field == 2 { ">" } else { " " }
        )));
        if let Some(hint) = &self.hint {
            lines.push(Line::from(Span::styled(
                hint.clone(),
                Style::default().fg(Color::Red),
            )));
        }
        lines.push(Line::from(Span::styled(
            "Enter: run fail-closed swap via pmcp harness history swap | Esc: cancel",
            Style::default().fg(Color::DarkGray),
        )));
        lines
    }
}

pub const SPAWN_RUNTIMES: &[(&str, &str)] = &[
    ("agy", "agy"),
    ("claude", "claude"),
    ("codex", "codex"),
    ("gemini", "gemini"),
];

#[derive(Debug, PartialEq, Eq)]
pub enum SpawnOutcome {
    Stay,
    Close,
    Submit {
        name: String,
        runtime: String,
        cwd: Option<String>,
    },
}

pub struct SpawnModal {
    pub name: String,
    pub runtime_idx: usize,
    pub cwd: String,
    pub field: usize,
}

impl Default for SpawnModal {
    fn default() -> Self {
        Self::open()
    }
}

impl SpawnModal {
    pub fn open() -> SpawnModal {
        SpawnModal {
            name: String::new(),
            runtime_idx: 0,
            cwd: String::new(),
            field: 0,
        }
    }

    pub fn handle_key(&mut self, k: KeyEvent) -> SpawnOutcome {
        match k.code {
            KeyCode::Esc => SpawnOutcome::Close,
            KeyCode::Tab => {
                self.field = (self.field + 1) % 3;
                SpawnOutcome::Stay
            }
            KeyCode::Enter => {
                let name = self.name.trim().to_string();
                if name.is_empty() {
                    return SpawnOutcome::Stay;
                }
                let runtime = SPAWN_RUNTIMES[self.runtime_idx].0.to_string();
                let cwd = (!self.cwd.trim().is_empty()).then(|| self.cwd.trim().to_string());
                SpawnOutcome::Submit { name, runtime, cwd }
            }
            _ => match self.field {
                0 => {
                    match k.code {
                        KeyCode::Backspace => {
                            self.name.pop();
                        }
                        KeyCode::Char(c) if !k.modifiers.contains(KeyModifiers::CONTROL) => {
                            self.name.push(c);
                        }
                        _ => {}
                    }
                    SpawnOutcome::Stay
                }
                1 => {
                    match k.code {
                        KeyCode::Left | KeyCode::Up => {
                            self.runtime_idx = self.runtime_idx.saturating_sub(1);
                        }
                        KeyCode::Right | KeyCode::Down => {
                            self.runtime_idx = (self.runtime_idx + 1).min(SPAWN_RUNTIMES.len() - 1);
                        }
                        _ => {}
                    }
                    SpawnOutcome::Stay
                }
                _ => {
                    match k.code {
                        KeyCode::Backspace => {
                            self.cwd.pop();
                        }
                        KeyCode::Char(c) if !k.modifiers.contains(KeyModifiers::CONTROL) => {
                            self.cwd.push(c);
                        }
                        _ => {}
                    }
                    SpawnOutcome::Stay
                }
            },
        }
    }

    pub fn render_lines(&self) -> Vec<Line<'static>> {
        let cur = |idx: usize| if self.field == idx { ">" } else { " " };
        let runtime = SPAWN_RUNTIMES[self.runtime_idx].0;
        vec![
            Line::from(Span::styled(
                "SPAWN NEW WORKER (Tab next field | Enter spawn | Esc cancel)",
                Style::default()
                    .fg(Color::Black)
                    .bg(Color::Green)
                    .add_modifier(Modifier::BOLD),
            )),
            Line::from(format!(
                "{} Name   : {}{}",
                cur(0),
                self.name,
                if self.field == 0 { "_" } else { "" }
            )),
            Line::from(format!(
                "{} Runtime: < {runtime} >  (Left/Right to change)",
                cur(1)
            )),
            Line::from(format!(
                "{} CWD    : {}{}",
                cur(2),
                if self.cwd.is_empty() && self.field != 2 {
                    "(current directory)"
                } else {
                    self.cwd.as_str()
                },
                if self.field == 2 { "_" } else { "" }
            )),
        ]
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LifecycleOp {
    DetachAll,
    StopSigterm,
    RemoveExited,
    FitWidth,
}

#[derive(Debug, PartialEq, Eq)]
pub enum LifecycleOutcome {
    Stay,
    Close,
    Execute { id: String, op: LifecycleOp },
}

pub struct LifecycleModal {
    pub id: String,
    pub name: String,
    pub alive: bool,
    pub selected: usize,
}

const LIFECYCLE_ITEMS: &[(LifecycleOp, &str)] = &[
    (LifecycleOp::DetachAll, "1. Detach all attachers on this session"),
    (LifecycleOp::StopSigterm, "2. Graceful stop session (SIGTERM)"),
    (LifecycleOp::RemoveExited, "3. Remove exited session record"),
    (LifecycleOp::FitWidth, "4. Fit session width to current pane"),
];

impl LifecycleModal {
    pub fn open(info: &SessionInfo) -> LifecycleModal {
        LifecycleModal {
            id: info.id.clone(),
            name: info.name.clone(),
            alive: info.alive,
            selected: 0,
        }
    }

    pub fn handle_key(&mut self, k: KeyEvent) -> LifecycleOutcome {
        match k.code {
            KeyCode::Esc | KeyCode::Char('q') => LifecycleOutcome::Close,
            KeyCode::Up | KeyCode::Char('k') => {
                self.selected = self.selected.saturating_sub(1);
                LifecycleOutcome::Stay
            }
            KeyCode::Down | KeyCode::Char('j') => {
                self.selected = (self.selected + 1).min(LIFECYCLE_ITEMS.len() - 1);
                LifecycleOutcome::Stay
            }
            KeyCode::Enter => LifecycleOutcome::Execute {
                id: self.id.clone(),
                op: LIFECYCLE_ITEMS[self.selected].0,
            },
            _ => LifecycleOutcome::Stay,
        }
    }

    pub fn render_lines(&self) -> Vec<Line<'static>> {
        let state = if self.alive { "alive" } else { "exited" };
        let mut lines = vec![
            Line::from(Span::styled(
                format!(
                    "LIFECYCLE MENU: {} ({state}) [Up/Down select | Enter confirm | Esc cancel]",
                    safe(&self.name)
                ),
                Style::default()
                    .fg(Color::Black)
                    .bg(Color::Yellow)
                    .add_modifier(Modifier::BOLD),
            )),
        ];
        for (i, (_, label)) in LIFECYCLE_ITEMS.iter().enumerate() {
            let mark = if i == self.selected { "> " } else { "  " };
            let style = if i == self.selected {
                Style::default()
                    .fg(Color::Yellow)
                    .add_modifier(Modifier::BOLD)
            } else {
                Style::default()
            };
            lines.push(Line::from(Span::styled(format!("{mark}{label}"), style)));
        }
        lines
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sess(id: &str, name: &str, main: bool) -> SessionInfo {
        SessionInfo {
            id: id.into(),
            name: name.into(),
            runtime: "agy".into(),
            status: "idle".into(),
            alive: true,
            cols: 80,
            rows: 24,
            main,
            ..Default::default()
        }
    }

    fn key(code: KeyCode) -> KeyEvent {
        KeyEvent::new(code, KeyModifiers::NONE)
    }

    #[test]
    fn palette_filters_sessions_and_commands() {
        let sessions = vec![sess("s1", "alpha", true), sess("s2", "beta-worker", false)];
        let mut p = PaletteModal::open();
        p.handle_key(key(KeyCode::Char('b')), &sessions);
        p.handle_key(key(KeyCode::Char('e')), &sessions);
        p.handle_key(key(KeyCode::Char('t')), &sessions);
        assert_eq!(
            p.handle_key(key(KeyCode::Enter), &sessions),
            PaletteOutcome::FocusSession("s2".into())
        );
    }

    #[test]
    fn swap_and_spawn_and_lifecycle_modals_submit_cleanly() {
        let s = sess("s2", "worker-1", false);
        let mut sw = SwapModal::open(&s);
        sw.handle_key(key(KeyCode::Char('2')));
        assert_eq!(sw.handle_key(key(KeyCode::Enter)), SwapOutcome::Stay);
        assert!(sw.hint.is_some());
        for ch in ['/', 't', 'm', 'p', '/', 'a'] {
            sw.handle_key(key(KeyCode::Char(ch)));
        }
        assert_eq!(
            sw.handle_key(key(KeyCode::Enter)),
            SwapOutcome::Submit {
                id: "s2".into(),
                name: "worker-1".into(),
                target_runtime: "claude".into(),
                archive: "/tmp/a".into(),
                model: None,
            }
        );

        let mut sp = SpawnModal::open();
        for ch in ['w', '9'] {
            sp.handle_key(key(KeyCode::Char(ch)));
        }
        sp.handle_key(key(KeyCode::Tab));
        sp.handle_key(key(KeyCode::Right));
        assert_eq!(
            sp.handle_key(key(KeyCode::Enter)),
            SpawnOutcome::Submit {
                name: "w9".into(),
                runtime: "claude".into(),
                cwd: None,
            }
        );

        let mut lc = LifecycleModal::open(&s);
        lc.handle_key(key(KeyCode::Down));
        assert_eq!(
            lc.handle_key(key(KeyCode::Enter)),
            LifecycleOutcome::Execute {
                id: "s2".into(),
                op: LifecycleOp::StopSigterm,
            }
        );
    }
}
