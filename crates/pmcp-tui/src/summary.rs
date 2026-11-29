use crate::approval::pending_dialogs;
use crate::keys::HELP;
use crate::layout::LayoutKind;
use crate::state::{App, Panel, Phase, SessionInfo};
use crate::theme::{GroupBy, palette};
use ratatui::text::{Line, Span};

const STALL_MS: u64 = 5 * 60 * 1000;

pub fn is_stalled(s: &SessionInfo) -> bool {
    s.alive && matches!(s.status.as_str(), "busy" | "working") && s.idle_ms >= STALL_MS
}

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
    let pal = palette(app.theme);
    let dialogs = pending_dialogs(app).len();
    let workers = app.workers();
    let alive = workers.iter().filter(|w| w.alive).count();
    let idle_total = workers
        .iter()
        .filter(|w| w.alive && w.status == "idle")
        .count();
    let visible: Vec<&SessionInfo> = workers
        .iter()
        .copied()
        .filter(|w| {
            !(app.dock_idle_collapsed
                && app.group_by == GroupBy::Status
                && w.alive
                && w.status == "idle"
                && app.target.as_ref() != Some(&w.id))
        })
        .collect();
    let total = visible.len();
    let filter_tag = if app.dock_active_only {
        " [ACTIVE]"
    } else if app.group_by != GroupBy::Status {
        match app.group_by {
            GroupBy::Team => " [TEAM]",
            GroupBy::Runtime => " [RT]",
            GroupBy::Status => "",
        }
    } else {
        ""
    };
    let footer_rows = if app.dock_idle_collapsed && idle_total > 0 {
        7
    } else {
        6
    };
    let list_cap = max_rows.saturating_sub(1 + footer_rows).max(1);
    let sel = visible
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
    let mut lines = vec![Line::from(Span::styled(header, pal.header))];
    for (offset, w) in visible[start..end].iter().enumerate() {
        let i = start + offset;
        let shown = if app.target.as_ref() == Some(&w.id) {
            ">"
        } else if w.alive && (w.status == "dialog" || is_stalled(w)) {
            "!"
        } else {
            " "
        };
        let (badge, style) = if !w.alive {
            ("[DEAD]", pal.dead)
        } else if w.status == "dialog" {
            ("[DIALOG]", pal.dialog)
        } else if is_stalled(w) {
            ("[STALL]", pal.stall)
        } else {
            match w.status.as_str() {
                "busy" | "starting" | "working" => ("[BUSY]", pal.busy),
                "idle" => ("[IDLE]", pal.idle),
                _ => ("[OTHER]", pal.muted),
            }
        };
        let age = age_label(w.state_since, now_ms);
        let pill = w
            .git_pill
            .as_deref()
            .filter(|p| *p != "clean" && !p.is_empty())
            .map(|p| format!(" [{p}]"))
            .unwrap_or_default();
        let act = w
            .last_activity
            .as_deref()
            .filter(|_| matches!(w.status.as_str(), "busy" | "working"))
            .map(|a| {
                let s = safe(a);
                let cut: String = s.chars().take(16).collect();
                format!(" {cut}")
            })
            .unwrap_or_default();
        let suffix = if age.is_empty() {
            format!("{pill}{act}")
        } else {
            format!(" {age}{pill}{act}")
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
    if app.dock_idle_collapsed && idle_total > 0 {
        lines.push(Line::from(Span::styled(
            format!("  + IDLE ({idle_total}) [Ctrl-g I]"),
            pal.muted,
        )));
    }
    lines.push(Line::from(""));
    for hint in [
        "Alt+a/p | Ctrl-g s/n/x/D",
        "Alt+Up/Dn/Pg: dock | ;: last",
        "Ctrl-g v/-: split | z: zoom",
        "Ctrl-g I/G/T: view | F2: sys",
        "Ctrl-g d/q: detach | ?: keys",
    ] {
        lines.push(Line::from(Span::styled(hint, pal.muted)));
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
    let stalled = app.sessions.iter().filter(|s| is_stalled(s)).count();
    let busy = app
        .sessions
        .iter()
        .filter(|s| s.alive && matches!(s.status.as_str(), "busy" | "starting" | "working"))
        .count();
    let idle = alive.saturating_sub(dialogs + busy);
    let mut rt_counts = std::collections::BTreeMap::new();
    for s in app.sessions.iter().filter(|s| s.alive) {
        *rt_counts.entry(s.runtime.as_str()).or_insert(0usize) += 1;
    }
    let mix = rt_counts
        .into_iter()
        .map(|(k, v)| format!("{v} {k}"))
        .collect::<Vec<_>>()
        .join("·");
    let ram = app
        .sysmon
        .as_ref()
        .map(|m| {
            format!(
                " | RAM {:.1}/{:.1}G",
                m.mem_used_mb as f64 / 1024.0,
                m.mem_total_mb as f64 / 1024.0
            )
        })
        .unwrap_or_default();
    let mix_tag = if mix.is_empty() {
        String::new()
    } else {
        format!(" | {mix}")
    };
    let status_row = match (&app.notice, app.event_ticker.back()) {
        (Some(msg), _) => safe(msg),
        (None, Some(evt)) => format!("EVENT: {}", safe(evt)),
        (None, None) => "No automatic wake or input replay from this view.".into(),
    };
    let target_pill = app
        .target_info()
        .and_then(|s| s.git_pill.as_deref())
        .map(|p| format!(" [{p}]"))
        .unwrap_or_default();
    vec![
        format!("{target}{target_pill}"),
        format!(
            "FLEET: {alive}/{} | DIALOG: {dialogs} | BUSY: {busy} | STALL: {stalled} | IDLE: {idle} | DEAD: {dead}{ram}{mix_tag}",
            app.sessions.len()
        ),
        status_row,
        "HINT: Ctrl-g p Palette | s Swap | n Spawn | x Ops | D Diff | F2 SysMon | d Detach".into(),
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
