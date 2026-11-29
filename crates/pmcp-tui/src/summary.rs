use crate::approval::pending_dialogs;
use crate::keys::HELP;
use crate::layout::LayoutKind;
use crate::state::{App, Panel, Phase};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};

// Text for the dock, coordination and status rows, worded like the tmux workspace's panels.
pub fn safe(value: &str) -> String {
    value
        .chars()
        .map(|c| match c {
            '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}' => '?',
            c => c,
        })
        .collect()
}

fn short(id: &str) -> &str {
    &id[..id.len().min(8)]
}

pub fn age_label(since_ms: u64, now_ms: u64) -> String {
    if since_ms == 0 || now_ms < since_ms {
        return String::new();
    }
    let secs = (now_ms - since_ms) / 1000;
    if secs < 60 {
        format!("{secs}s")
    } else if secs < 3600 {
        format!("{}m", secs / 60)
    } else {
        format!("{}h", secs / 3600)
    }
}

pub fn dock_lines(app: &App) -> Vec<String> {
    let mut lines = vec!["WORKERS / observe only".to_string()];
    for (i, w) in app.workers().iter().enumerate() {
        let shown = if app.target.as_ref() == Some(&w.id) {
            ">"
        } else if w.alive && w.status == "dialog" {
            "!"
        } else {
            " "
        };
        let state = if w.alive {
            w.status.as_str()
        } else {
            "unavailable"
        };
        lines.push(format!(
            "{shown}{}. {} {} {}",
            i + 1,
            safe(&w.runtime),
            safe(short(&w.name)),
            safe(state)
        ));
    }
    lines.extend(
        [
            "",
            "Alt+a / Ctrl-g a: approvals",
            "Ctrl-g v/-: split | z: zoom",
            "Ctrl-g w: observe worker",
            "Ctrl-g m: return to main",
            "Ctrl-g d: detach | ?: keys",
        ]
        .map(String::from),
    );
    lines
}

pub fn dock_styled_lines(app: &App, now_ms: u64, max_rows: usize) -> Vec<Line<'static>> {
    let dialogs = pending_dialogs(app).len();
    let workers = app.workers();
    let alive = workers.iter().filter(|w| w.alive).count();
    let total = workers.len();
    let filter_tag = if app.dock_active_only {
        " [ACTIVE]"
    } else {
        ""
    };
    let footer_rows = 6;
    let list_cap = max_rows.saturating_sub(1 + footer_rows).max(1);
    let sel = workers
        .iter()
        .position(|w| app.target.as_ref() == Some(&w.id))
        .unwrap_or(0);
    let start = if total <= list_cap {
        0
    } else if sel >= list_cap {
        (sel + 1 - list_cap).min(total - list_cap)
    } else {
        app.dock_scroll.min(total - list_cap)
    };
    let end = (start + list_cap).min(total);
    let page_tag = if total > list_cap {
        format!(" [{}-{}/{total}]", start + 1, end)
    } else {
        String::new()
    };
    let header = if dialogs > 0 {
        format!("WORKERS ({alive} alive | {dialogs} DIALOG){filter_tag}{page_tag}")
    } else if !filter_tag.is_empty() || !page_tag.is_empty() {
        format!("WORKERS ({alive} alive){filter_tag}{page_tag}")
    } else {
        "WORKERS / observe only".to_string()
    };
    let mut lines = vec![Line::from(Span::styled(
        header,
        Style::default().add_modifier(Modifier::BOLD),
    ))];
    for (offset, w) in workers[start..end].iter().enumerate() {
        let i = start + offset;
        let shown = if app.target.as_ref() == Some(&w.id) {
            ">"
        } else if w.alive && w.status == "dialog" {
            "!"
        } else {
            " "
        };
        let (badge, style) = if !w.alive {
            (
                "[DEAD]",
                Style::default().fg(Color::Red).add_modifier(Modifier::DIM),
            )
        } else {
            match w.status.as_str() {
                "dialog" => (
                    "[DIALOG]",
                    Style::default()
                        .fg(Color::Yellow)
                        .add_modifier(Modifier::BOLD),
                ),
                "busy" | "starting" | "working" => ("[BUSY]", Style::default().fg(Color::Cyan)),
                "idle" => ("[IDLE]", Style::default().fg(Color::Green)),
                _ => ("[OTHER]", Style::default().fg(Color::Gray)),
            }
        };
        let age = age_label(w.state_since, now_ms);
        let suffix = if age.is_empty() {
            String::new()
        } else {
            format!(" {age}")
        };
        let prefix = format!(
            "{shown}{}. {} {} ",
            i + 1,
            safe(&w.runtime),
            safe(short(&w.name))
        );
        lines.push(Line::from(vec![
            Span::raw(prefix),
            Span::styled(badge, style),
            Span::raw(suffix),
        ]));
    }
    lines.push(Line::from(""));
    for hint in [
        "Alt+a / Ctrl-g a: approvals",
        "Alt+Up/Dn/Pg: dock | ;: last",
        "Ctrl-g v/-: split | z: zoom",
        "Ctrl-g f: 2x2 wall | u: active",
        "Ctrl-g d: detach | ?: keys",
    ] {
        lines.push(Line::from(Span::styled(
            hint,
            Style::default().fg(Color::DarkGray),
        )));
    }
    lines
}

pub fn target_status(app: &App) -> String {
    let role = match app.target_info() {
        Some(s) if s.main => "MAIN",
        Some(_) => "WORKER",
        None => "NO TARGET",
    };
    let name = app.target_info().map(|s| safe(&s.name)).unwrap_or_default();
    let phase = match app.phase {
        Phase::ReadOnly => "OBSERVE / INPUT OFF",
        Phase::Acquiring => "REQUESTING CONTROL / INPUT OFF",
        Phase::Connecting => "CONNECTING WRITER / INPUT OFF",
        Phase::Controlled => "CONTROL READY / INPUT ON",
        Phase::Releasing => "RELEASING CONTROL / INPUT OFF",
        Phase::Uncertain => "CONTROL UNKNOWN / INPUT OFF",
    };
    format!("{role} {name} | {phase}")
}

pub fn coordination_lines(app: &App) -> Vec<String> {
    let target = format!("TARGET {}", target_status(app));
    if let Some(f) = &app.failure {
        return vec![
            target,
            format!("ERROR {} ({})", safe(&f.code), safe(&f.action)),
            safe(&f.hint),
            "No input replay. Ctrl-g ! dismisses this error; Ctrl-g ? shows keys.".into(),
        ];
    }
    let alive = app.sessions.iter().filter(|s| s.alive).count();
    let dead = app.sessions.len().saturating_sub(alive);
    let dialogs = pending_dialogs(app).len();
    let busy = app
        .sessions
        .iter()
        .filter(|s| s.alive && matches!(s.status.as_str(), "busy" | "starting" | "working"))
        .count();
    let idle = alive.saturating_sub(dialogs + busy);
    let status_row = match &app.notice {
        Some(msg) => safe(msg),
        None => "No automatic wake or input replay from this view.".into(),
    };
    vec![
        target,
        format!(
            "FLEET: {alive}/{} alive | DIALOG: {dialogs} | BUSY: {busy} | IDLE: {idle} | DEAD: {dead}",
            app.sessions.len()
        ),
        status_row,
        "HINT: Ctrl-g p Palette | Ctrl-g s Swap | Ctrl-g n Spawn | Ctrl-g x Ops | Ctrl-g d Detach | Ctrl-g ? Keys".into(),
    ]
}

pub fn status_line(app: &App) -> String {
    if app.panel == Panel::Help {
        return HELP.to_string();
    }
    let mut parts = Vec::new();
    match app.layout.kind {
        LayoutKind::Single => {}
        LayoutKind::Zoom => parts.push("ZOOM".to_string()),
        LayoutKind::DualVertical | LayoutKind::DualHorizontal => {
            parts.push(format!("DUAL[{}]", app.focused_slot + 1));
        }
        LayoutKind::Wall => parts.push("WALL".to_string()),
    }
    parts.push(target_status(app));
    if app.phase == Phase::ReadOnly
        && let (Some(info), Some((pane_w, _))) = (app.target_info(), app.pane())
        && info.cols > pane_w
    {
        parts.push(format!("[clipped {pane_w}/{}]", info.cols));
    }
    let dialogs = pending_dialogs(app).len();
    if dialogs > 0 {
        parts.push(format!("[!] {dialogs} DIALOG"));
    }
    if app.keys.locked {
        parts.push("LOCK".to_string());
    }
    if app.panel == Panel::CopyMode {
        parts.push("COPY".to_string());
    }
    parts.push(if app.mouse_enabled {
        "mouse:ON".to_string()
    } else {
        "mouse:OFF".to_string()
    });
    match &app.failure {
        Some(f) => parts.push(format!("ERROR {}", safe(&f.code))),
        None if app.phase == Phase::ReadOnly => {
            parts.push("q quit | Ctrl-g d detach | ? keys".to_string());
        }
        None => parts.push("Ctrl-g d detach | ? keys".to_string()),
    }
    parts.join(" | ")
}
