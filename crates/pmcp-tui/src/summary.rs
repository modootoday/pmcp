use crate::approval::pending_dialogs;
use crate::keys::{Action, HELP};
use crate::layout::{LayoutKind, pane_inner};
use crate::state::{App, Panel, Phase, SessionInfo};
use crate::sysmon::block_sparkline;
use crate::theme::{Glyphs, GroupBy, palette_with};
use ratatui::style::Style;
use ratatui::text::{Line, Span};

const STALL_MS: u64 = 5 * 60 * 1000;

pub fn is_stalled(s: &SessionInfo) -> bool {
    s.alive && matches!(s.status.as_str(), "busy" | "working") && s.idle_ms >= STALL_MS
}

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
    &id[..id.len().min(10)]
}

pub fn display_width(s: &str) -> usize {
    s.chars()
        .map(|c| {
            if ('\u{1100}'..='\u{11ff}').contains(&c)
                || ('\u{ac00}'..='\u{d7a3}').contains(&c)
                || ('\u{2e80}'..='\u{9fff}').contains(&c)
                || ('\u{f900}'..='\u{faff}').contains(&c)
            {
                2
            } else {
                1
            }
        })
        .sum()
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

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FleetHit {
    Session(String),
    IdleToggle,
}

fn status_visual(
    s: &SessionInfo,
    g: &Glyphs,
    pal: &crate::theme::Palette,
) -> (&'static str, &'static str, Style) {
    if !s.alive {
        (g.dead, "DEAD", pal.dead)
    } else if s.status == "dialog" {
        ("!", "DIALOG", pal.dialog)
    } else if is_stalled(s) {
        ("!", "STALL", pal.stall)
    } else {
        match s.status.as_str() {
            "busy" | "starting" | "working" => (g.busy, "BUSY", pal.busy),
            "idle" => (g.idle, "IDLE", pal.idle),
            _ => (g.idle, "OTHER", pal.muted),
        }
    }
}

pub fn top_bar_line(app: &App, now_ms: u64) -> (Line<'static>, Option<(u16, u16)>) {
    let pal = palette_with(app.theme, app.no_color);
    let g = Glyphs::for_ascii(app.ascii_borders);
    let total = app.sessions.len();
    let alive = app.sessions.iter().filter(|s| s.alive).count();
    let dialogs = pending_dialogs(app).len();
    let busy = app
        .sessions
        .iter()
        .filter(|s| s.alive && matches!(s.status.as_str(), "busy" | "starting" | "working"))
        .count();
    let idle = alive.saturating_sub(dialogs + busy);

    let secs = now_ms / 1000;
    let hh = (secs / 3600) % 24;
    let mm = (secs / 60) % 60;
    let clock = format!("{hh:02}:{mm:02}Z");

    let cpu_str = match &app.sysmon {
        Some(m) if app.reduce_motion => format!("CPU {}%", m.cpu_pct),
        Some(m) => {
            let sp = block_sparkline(&app.sysmon_history.cpu, &g);
            let tail: String = sp
                .chars()
                .rev()
                .take(4)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            if tail.is_empty() {
                format!("CPU {}%", m.cpu_pct)
            } else {
                format!("CPU {}% {tail}", m.cpu_pct)
            }
        }
        None => "CPU --%".into(),
    };
    let ram_str = app
        .sysmon
        .as_ref()
        .map(|m| {
            format!(
                "RAM {:.1}/{:.1}G",
                m.mem_used_mb as f64 / 1024.0,
                m.mem_total_mb as f64 / 1024.0
            )
        })
        .unwrap_or_else(|| "RAM --G".into());

    let mut spans = vec![
        Span::styled(" pmcp cockpit ", pal.bar_fg),
        Span::styled(" | ", pal.bar_bg),
        Span::styled(format!("{} {alive}/{total} alive", g.busy), pal.idle),
        Span::styled(" | ", pal.bar_bg),
    ];

    let dialog_start = spans
        .iter()
        .map(|s| display_width(&s.content))
        .sum::<usize>() as u16;
    let dialog_txt = format!("[! {dialogs} dialog]");
    let dialog_end = dialog_start + display_width(&dialog_txt) as u16;
    spans.push(Span::styled(
        dialog_txt,
        if dialogs > 0 {
            pal.dialog_urgent
        } else {
            pal.bar_bg
        },
    ));

    let phase_tag = if app.phase == Phase::Controlled {
        format!(" {}CONTROL ON{} |", g.badge_l, g.badge_r)
    } else if app.keys.locked {
        " [ALT-LOCK] |".to_string()
    } else {
        String::new()
    };
    if !phase_tag.is_empty() {
        spans.push(Span::styled(" | ", pal.bar_bg));
        spans.push(Span::styled(
            phase_tag.trim_end_matches('|').to_string(),
            if app.phase == Phase::Controlled {
                pal.control_badge
            } else {
                pal.dialog
            },
        ));
    }

    spans.extend([
        Span::styled(" | ", pal.bar_bg),
        Span::styled(format!("{} {busy} busy", g.busy), pal.busy),
        Span::styled(" | ", pal.bar_bg),
        Span::styled(format!("{} {idle} idle", g.idle), pal.bar_bg),
        Span::styled(" | ", pal.bar_bg),
        Span::styled(cpu_str, pal.bar_bg),
        Span::styled(" | ", pal.bar_bg),
        Span::styled(ram_str, pal.bar_bg),
        Span::styled(" | ", pal.bar_bg),
        Span::styled(format!("{clock} "), pal.bar_fg),
    ]);

    (Line::from(spans), Some((dialog_start, dialog_end)))
}

pub fn bottom_bar_pills(app: &App) -> Vec<(String, Option<Action>, Style)> {
    let pal = palette_with(app.theme, app.no_color);
    let g = Glyphs::for_ascii(app.ascii_borders);
    let dialogs = pending_dialogs(app).len();
    let count = app.fleet_order().len().saturating_sub(1);
    if app.keys.is_armed() {
        return vec![
            (
                format!("[ PREFIX: Ctrl-{} ]", app.keys.prefix),
                None,
                pal.prefix_fg,
            ),
            ("[c] Control".into(), Some(Action::Control), pal.pill_fg),
            ("[r] Release".into(), Some(Action::Release), pal.pill_fg),
            (
                "[a] Approvals".into(),
                Some(Action::ApprovalQueue),
                pal.pill_fg,
            ),
            (
                "[v/-] Split".into(),
                Some(Action::SplitVertical),
                pal.pill_bg,
            ),
            ("[z] Zoom".into(), Some(Action::ToggleZoom), pal.pill_bg),
            ("[f] Wall".into(), Some(Action::ToggleWall), pal.pill_bg),
            ("[[] Copy".into(), Some(Action::CopyMode), pal.pill_bg),
            ("[D] Diff".into(), Some(Action::GitDiff), pal.pill_bg),
            ("[p] Palette".into(), Some(Action::Palette), pal.pill_bg),
            ("[T] Theme".into(), Some(Action::CycleTheme), pal.pill_bg),
            ("[d] Out".into(), Some(Action::Detach), pal.pill_bg),
        ];
    }

    let mut pills = Vec::new();
    if app.phase == Phase::Controlled {
        pills.push((
            format!("{} CONTROL ON {}", g.badge_l, g.badge_r),
            None,
            pal.control_badge,
        ));
        pills.push((
            "[Ctrl-g r] Release".into(),
            Some(Action::Release),
            pal.pill_fg,
        ));
    } else if app.target_info().is_some_and(|s| s.alive) {
        pills.push((
            "[Ctrl-g c] Control".into(),
            Some(Action::Control),
            pal.pill_fg,
        ));
    }
    pills.extend([
        (
            format!("[Alt+{}/{}] Browse(0..{count})", g.arrow_up, g.arrow_down),
            Some(Action::DockStep(1)),
            pal.pill_bg,
        ),
        ("[Alt+0] Main".into(), Some(Action::Main), pal.pill_fg),
        ("[Alt+;] Prev".into(), Some(Action::LastWorker), pal.pill_bg),
        (
            format!("[Alt+a] Approvals({dialogs})"),
            Some(Action::ApprovalQueue),
            if dialogs > 0 {
                pal.dialog_urgent
            } else {
                pal.pill_bg
            },
        ),
        (
            "[Ctrl-g v] Split".into(),
            Some(Action::SplitVertical),
            pal.pill_bg,
        ),
        (
            "[F2] SysMon".into(),
            Some(Action::SystemMonitor),
            pal.pill_bg,
        ),
        ("[?] Help".into(), Some(Action::Help), pal.pill_fg),
        ("[Ctrl-g d] Out".into(), Some(Action::Detach), pal.pill_bg),
    ]);
    pills
}

pub fn bottom_bar_line(app: &App) -> (Line<'static>, Vec<(u16, u16, Action)>) {
    let pal = palette_with(app.theme, app.no_color);
    let pills = bottom_bar_pills(app);
    let mut spans = vec![Span::styled(" ", pal.bar_bg)];
    let mut hits = Vec::new();
    let mut x = 1u16;
    if let Some(note) = app.active_notice() {
        if app.phase == Phase::Controlled {
            let g = Glyphs::for_ascii(app.ascii_borders);
            let badge = format!("{} CONTROL ON {} ", g.badge_l, g.badge_r);
            x += display_width(&badge) as u16;
            spans.push(Span::styled(badge, pal.control_badge));
        }
        let msg = format!(" {} ", safe(note));
        x += display_width(&msg) as u16;
        spans.push(Span::styled(msg, pal.dialog));
        let dismiss = " [Esc: dismiss]";
        let dw = display_width(dismiss) as u16;
        hits.push((x, x + dw, Action::Dismiss));
        x += dw;
        spans.push(Span::styled(dismiss, pal.muted));
        spans.push(Span::styled("  ", pal.bar_bg));
        x += 2;
    }
    for (idx, (label, action, style)) in pills.into_iter().enumerate() {
        if idx > 0 {
            spans.push(Span::styled(" ", pal.bar_bg));
            x += 1;
        }
        let w = display_width(&label) as u16;
        if let Some(act) = action {
            hits.push((x, x + w, act));
        }
        spans.push(Span::styled(label, style));
        x += w;
    }
    (Line::from(spans), hits)
}

pub fn compact_tab_strip(app: &App) -> (Line<'static>, Vec<(u16, u16, String)>) {
    let pal = palette_with(app.theme, app.no_color);
    let g = Glyphs::for_ascii(app.ascii_borders);
    let order = app.fleet_order();
    let mut spans = vec![Span::styled(" ", pal.bar_bg)];
    let mut hits = Vec::new();
    let mut x = 1u16;
    for (slot, s) in order.into_iter().enumerate() {
        if slot > 0 {
            spans.push(Span::styled(" ", pal.bar_bg));
            x += 1;
        }
        let is_target = app.target.as_ref() == Some(&s.id);
        let mark = if slot == 0 {
            g.star
        } else if !s.alive {
            g.dead
        } else if s.status == "dialog" {
            "!"
        } else if matches!(s.status.as_str(), "busy" | "starting" | "working") {
            g.busy
        } else {
            g.idle
        };
        let tail = if is_target { "*" } else { "" };
        let short_name: String = safe(&s.name).chars().take(10).collect();
        let tab = format!("[{slot}:{mark}{short_name}{tail}]");
        let w = display_width(&tab) as u16;
        hits.push((x, x + w, s.id.clone()));
        let st = if is_target {
            pal.active_row
        } else if s.alive && s.status == "dialog" {
            pal.dialog
        } else {
            pal.pill_bg
        };
        spans.push(Span::styled(tab, st));
        x += w;
    }
    (Line::from(spans), hits)
}

pub fn dock_lines(app: &App) -> Vec<String> {
    let g = Glyphs::for_ascii(app.ascii_borders);
    let order = app.fleet_order();
    let mut lines = vec![format!("FLEET ({}) / observe only", order.len())];
    for (slot, s) in order.iter().enumerate() {
        let shown = if app.target.as_ref() == Some(&s.id) {
            ">"
        } else if s.alive && s.status == "dialog" {
            "!"
        } else {
            " "
        };
        let role = if slot == 0 { g.star } else { " " };
        let state = if s.alive {
            s.status.as_str()
        } else {
            "unavailable"
        };
        lines.push(format!(
            "{shown}{role}{slot}. {} {} {}",
            safe(&s.runtime),
            safe(short(&s.name)),
            safe(state)
        ));
    }
    lines.extend(
        [
            "",
            "Alt+a / Ctrl-g a: approvals",
            "Ctrl-g v/-: split | z: zoom",
            "Alt+Up/Dn: browse 0..N | Alt+0: main",
            "Ctrl-g d: detach | ?: keys",
        ]
        .map(String::from),
    );
    lines
}

fn build_fleet_entries(
    app: &App,
    now_ms: u64,
    inner_w: usize,
) -> Vec<(Line<'static>, Option<FleetHit>, Option<String>)> {
    let pal = palette_with(app.theme, app.no_color);
    let g = Glyphs::for_ascii(app.ascii_borders);
    let order = app.fleet_order();
    let mut entries: Vec<(Line<'static>, Option<FleetHit>, Option<String>)> = Vec::new();
    let slot_of = |id: &str| order.iter().position(|row| row.id == id).unwrap_or(0);

    let push_session_row = |entries: &mut Vec<(Line<'static>, Option<FleetHit>, Option<String>)>,
                            s: &SessionInfo,
                            slot: usize,
                            two_line: bool| {
        let is_target = app.target.as_ref() == Some(&s.id);
        let (sym, badge, st_style) = status_visual(s, &g, &pal);
        let sel = if is_target { g.focus_mark } else { " " };
        let lead = if slot == 0 {
            format!("{sel} {} {slot} ", g.star)
        } else {
            format!("{sel}{slot:>2} ")
        };
        let age = age_label(s.state_since, now_ms);
        let role_tag = if slot == 0 { " MAIN" } else { "" };
        let name: String = safe(&s.name).chars().take(12).collect();
        let rt: String = safe(&s.runtime).chars().take(6).collect();
        let line1 = Line::from(vec![
            Span::styled(
                format!("{lead}{name} "),
                if is_target { pal.active_row } else { pal.header },
            ),
            Span::styled(format!("({rt}) "), pal.muted),
            Span::styled(format!("{sym} [{badge}]{role_tag}"), st_style),
        ]);
        entries.push((line1, Some(FleetHit::Session(s.id.clone())), Some(s.id.clone())));

        if two_line {
            let pill = s
                .git_pill
                .as_deref()
                .filter(|p| !p.is_empty() && *p != "clean")
                .map(|p| format!("[{p}] "))
                .unwrap_or_default();
            let tool_tag = s
                .active_tool
                .as_deref()
                .filter(|t| !t.is_empty() && matches!(s.status.as_str(), "busy" | "working"))
                .map(|t| format!("tool:{} ", safe(t)))
                .unwrap_or_default();
            let act = s
                .last_activity
                .as_deref()
                .map(safe)
                .unwrap_or_else(|| s.cwd.as_deref().map(safe).unwrap_or_default());
            let act_full = if tool_tag.is_empty() {
                act
            } else if act.is_empty() {
                tool_tag.trim_end().to_string()
            } else {
                format!("{tool_tag}{act}")
            };
            let detail_budget = inner_w.saturating_sub(5 + pill.len() + age.len()).max(8);
            let cut: String = act_full.chars().take(detail_budget).collect();
            let line2 = Line::from(vec![
                Span::styled("    ", pal.muted),
                Span::styled(pill, pal.busy),
                Span::styled(
                    format!("{lead}{name} "),
                    if is_target {
                        pal.active_row
                    } else {
                        pal.header
                    },
                ),
                Span::styled(format!("({rt}) "), pal.muted),
                Span::styled(format!("{sym} [{badge}]{role_tag}"), st_style),
            ]);
            entries.push((
                line1,
                Some(FleetHit::Session(s.id.clone())),
                Some(s.id.clone()),
            ));

            if two_line {
                let pill = s
                    .git_pill
                    .as_deref()
                    .filter(|p| !p.is_empty() && *p != "clean")
                    .map(|p| format!("[{p}] "))
                    .unwrap_or_default();
                let act = s
                    .last_activity
                    .as_deref()
                    .map(safe)
                    .unwrap_or_else(|| s.cwd.as_deref().map(safe).unwrap_or_default());
                let detail_budget = inner_w.saturating_sub(5 + pill.len() + age.len()).max(8);
                let cut: String = act.chars().take(detail_budget).collect();
                let line2 = Line::from(vec![
                    Span::styled("    ", pal.muted),
                    Span::styled(pill, pal.busy),
                    Span::styled(
                        if age.is_empty() {
                            cut
                        } else if cut.is_empty() {
                            age
                        } else {
                            format!("{cut} {age}")
                        },
                        pal.muted,
                    ),
                ]);
                entries.push((
                    line2,
                    Some(FleetHit::Session(s.id.clone())),
                    Some(s.id.clone()),
                ));
            }
        };

    if let Some(main_s) = order.first().copied() {
        push_session_row(&mut entries, main_s, 0, false);
        entries.push((
            Line::from(Span::styled(
                g.double_h.to_string().repeat(inner_w.max(8)),
                pal.border,
            )),
            None,
            None,
        ));
    }

    let workers = &order.get(1..).unwrap_or(&[]);
    if app.group_by != GroupBy::Status {
        let mut by_key: std::collections::BTreeMap<String, Vec<&SessionInfo>> =
            std::collections::BTreeMap::new();
        for w in *workers {
            let key = match app.group_by {
                GroupBy::Team => w.group.clone().unwrap_or_else(|| "ungrouped".into()),
                GroupBy::Runtime => w.runtime.clone(),
                GroupBy::Status => String::new(),
            };
            by_key.entry(key).or_default().push(w);
        }
        for (grp, list) in by_key {
            entries.push((
                Line::from(Span::styled(
                    format!("{} ({})", grp.to_uppercase(), list.len()),
                    pal.header,
                )),
                None,
                None,
            ));
            for w in list {
                let two = w.alive && !matches!(w.status.as_str(), "idle");
                push_session_row(&mut entries, w, slot_of(&w.id), two);
            }
        }
        return entries;
    }

    let attention: Vec<&SessionInfo> = workers
        .iter()
        .copied()
        .filter(|w| w.alive && (w.status == "dialog" || is_stalled(w)))
        .collect();
    if !attention.is_empty() {
        entries.push((
            Line::from(Span::styled(
                format!("NEEDS ATTENTION ({})", attention.len()),
                pal.dialog,
            )),
            None,
            None,
        ));
        for w in attention {
            push_session_row(&mut entries, w, slot_of(&w.id), true);
        }
    }

    let active: Vec<&SessionInfo> = workers
        .iter()
        .copied()
        .filter(|w| {
            w.alive
                && !is_stalled(w)
                && matches!(w.status.as_str(), "busy" | "starting" | "working")
        })
        .collect();
    if !active.is_empty() {
        entries.push((
            Line::from(Span::styled(format!("ACTIVE ({})", active.len()), pal.busy)),
            None,
            None,
        ));
        for w in active {
            push_session_row(&mut entries, w, slot_of(&w.id), true);
        }
    }

    let idle: Vec<&SessionInfo> = workers
        .iter()
        .copied()
        .filter(|w| {
            w.alive
                && !matches!(
                    w.status.as_str(),
                    "dialog" | "busy" | "starting" | "working"
                )
        })
        .collect();
    if !idle.is_empty() {
        let fold = if app.dock_idle_collapsed {
            g.fold_closed
        } else {
            g.fold_open
        };
        entries.push((
            Line::from(Span::styled(
                format!("IDLE ({}) [{fold} Space]", idle.len()),
                pal.muted,
            )),
            Some(FleetHit::IdleToggle),
            None,
        ));
        if !app.dock_idle_collapsed {
            for w in idle {
                push_session_row(&mut entries, w, slot_of(&w.id), false);
            }
        }
    }

    let dead: Vec<&SessionInfo> = workers.iter().copied().filter(|w| !w.alive).collect();
    if !dead.is_empty() {
        entries.push((
            Line::from(Span::styled(format!("EXITED ({})", dead.len()), pal.dead)),
            None,
            None,
        ));
        for w in dead {
            push_session_row(&mut entries, w, slot_of(&w.id), false);
        }
    }

    entries
}

pub fn dock_fleet_view(
    app: &App,
    now_ms: u64,
    max_rows: usize,
    inner_w: usize,
) -> (Vec<Line<'static>>, Vec<Option<FleetHit>>) {
    let entries = build_fleet_entries(app, now_ms, inner_w);
    let total = entries.len();
    let cap = max_rows.max(1);
    let sel_row = app
        .target
        .as_ref()
        .and_then(|id| {
            entries
                .iter()
                .position(|(_, _, row_id)| row_id.as_ref() == Some(id))
        })
        .unwrap_or(0);
    let start = if total <= cap {
        0
    } else if sel_row >= cap {
        (sel_row + 1 - cap).min(total - cap)
    } else {
        app.dock_scroll.min(total - cap)
    };
    let end = (start + cap).min(total);
    let lines = entries[start..end]
        .iter()
        .map(|(l, _, _)| l.clone())
        .collect();
    let hits = entries[start..end]
        .iter()
        .map(|(_, h, _)| h.clone())
        .collect();
    (lines, hits)
}

pub fn dock_styled_lines(app: &App, now_ms: u64, max_rows: usize) -> Vec<Line<'static>> {
    dock_fleet_view(app, now_ms, max_rows, 36).0
}

pub fn fleet_hit_at(
    app: &App,
    now_ms: u64,
    max_rows: usize,
    inner_w: usize,
    rel_row: usize,
) -> Option<FleetHit> {
    dock_fleet_view(app, now_ms, max_rows, inner_w)
        .1
        .into_iter()
        .nth(rel_row)
        .flatten()
}

pub fn pane_title_top(
    app: &App,
    info: Option<&SessionInfo>,
    slot_num: Option<usize>,
    is_focused: bool,
    now_ms: u64,
) -> Line<'static> {
    let pal = palette_with(app.theme, app.no_color);
    let g = Glyphs::for_ascii(app.ascii_borders);
    let title_lead = match info {
        Some(s) if s.main => format!(
            " {} MAIN: {} ({}) ",
            g.star,
            safe(&s.name),
            safe(&s.runtime)
        ),
        Some(s) => {
            let num = slot_num
                .or_else(|| app.fleet_order().iter().position(|r| r.id == s.id))
                .unwrap_or(1);
            format!(
                " {} {num}: {} ({}) ",
                g.focus_mark,
                safe(&s.name),
                safe(&s.runtime)
            )
        }
        None => " NO SESSION ".to_string(),
    };

    let (badge_txt, badge_style) = if is_focused && app.panel == Panel::CopyMode {
        let extra = app
            .copy_mode
            .as_ref()
            .map(|cm| {
                let total = cm.lines.len();
                let scroll = total.saturating_sub(1).saturating_sub(cm.cursor_row);
                if cm.query.is_empty() {
                    format!(" scroll {scroll}/{total}")
                } else {
                    let pos = cm
                        .matches
                        .iter()
                        .position(|&r| r == cm.cursor_row)
                        .map_or(0, |i| i + 1);
                    format!(
                        " scroll {scroll}/{total} | match {pos}/{}",
                        cm.matches.len()
                    )
                }
            })
            .unwrap_or_default();
        (format!(" [ COPY MODE ]{extra} "), pal.copy_border)
    } else if is_focused && app.phase == Phase::Controlled {
        (
            format!(
                " {} CONTROL ON {} INPUT LIVE {} ",
                g.badge_l, g.mid_dot, g.badge_r
            ),
            pal.control_badge,
        )
    } else if info.is_some_and(|s| s.alive && s.status == "dialog") {
        let age = info
            .map(|s| age_label(s.state_since, now_ms))
            .filter(|a| !a.is_empty())
            .map(|a| format!(" {}{a}", g.mid_dot))
            .unwrap_or_default();
        (format!(" [ DIALOG{age} ] "), pal.dialog_urgent)
    } else if is_focused {
        match app.phase {
            Phase::ReadOnly => (format!(" [ OBSERVE {} INPUT OFF ] ", g.mid_dot), pal.muted),
            Phase::Acquiring => (
                format!(" [ REQUESTING CONTROL {} INPUT OFF ] ", g.mid_dot),
                pal.dialog,
            ),
            Phase::Connecting => (
                format!(" [ CONNECTING WRITER {} INPUT OFF ] ", g.mid_dot),
                pal.dialog,
            ),
            Phase::Controlled => (
                format!(
                    " {} CONTROL ON {} INPUT LIVE {} ",
                    g.badge_l, g.mid_dot, g.badge_r
                ),
                pal.control_badge,
            ),
            Phase::Releasing => (
                format!(" [ RELEASING {} INPUT OFF ] ", g.mid_dot),
                pal.dialog,
            ),
            Phase::Uncertain => (
                format!(" [ CONTROL UNKNOWN {} INPUT OFF ] ", g.mid_dot),
                pal.stall,
            ),
        }
    } else {
        (" [ PREVIEW ] ".into(), pal.muted)
    };

    let mut spans = vec![
        Span::styled(title_lead, pal.header),
        Span::styled("--", pal.border),
        Span::styled(badge_txt, badge_style),
    ];
    if let Some(s) = info {
        let branch = s
            .git_branch
            .as_deref()
            .filter(|b| !b.is_empty())
            .map(|b| format!(" git:{b}"))
            .unwrap_or_default();
        let pill = s
            .git_pill
            .as_deref()
            .filter(|p| !p.is_empty())
            .map(|p| format!(" [{p}]"))
            .unwrap_or_default();
        if !branch.is_empty() || !pill.is_empty() {
            spans.push(Span::styled(" --", pal.border));
            spans.push(Span::styled(format!("{branch}{pill} "), pal.busy));
        }
        if let Some(tool) = s
            .active_tool
            .as_deref()
            .filter(|t| !t.is_empty() && matches!(s.status.as_str(), "busy" | "working"))
        {
            spans.push(Span::styled(" --", pal.border));
            spans.push(Span::styled(format!(" tool:{} ", safe(tool)), pal.busy));
        }
        if let Some(src) = s.state_source.as_deref() {
            let tag = match src {
                "hook" | "hook+screen" => Some("hook"),
                "channel" => Some("chan"),
                _ => None,
            };
            if let Some(tag) = tag {
                spans.push(Span::styled(format!("[{tag}] "), pal.muted));
            }
        }
    }
    Line::from(spans)
}

pub fn pane_bottom_parts(
    app: &App,
    info: Option<&SessionInfo>,
    outer: ratatui::layout::Rect,
    is_focused: bool,
) -> (Line<'static>, Option<(u16, u16)>) {
    let pal = palette_with(app.theme, app.no_color);
    let g = Glyphs::for_ascii(app.ascii_borders);
    let inner = pane_inner(outer);
    let mouse_state = if app.mouse_enabled { "ON" } else { "OFF" };
    let clip = if app.phase == Phase::ReadOnly
        && let Some(s) = info
        && s.cols > inner.width
    {
        format!(" {} clipped {}/{}", g.mid_dot, inner.width, s.cols)
    } else {
        String::new()
    };
    let left = format!(
        " {}x{} {} live tail (0/5k) {} mouse:{mouse_state}{clip} ",
        inner.width, inner.height, g.mid_dot, g.mid_dot
    );
    let mut spans = vec![Span::styled(left.clone(), pal.muted)];
    let mut control_hit = None;
    if is_focused {
        // Block title_bottom renders left-aligned immediately after the bottom-left corner glyph.
        let prefix_w = display_width(&left) as u16 + 2;
        let start_x = outer.x.saturating_add(1).saturating_add(prefix_w);
        let max_x = outer.x.saturating_add(outer.width.saturating_sub(1));
        if app.phase == Phase::Controlled {
            let label = " LEASE ACTIVE [Ctrl-g r / Click: Release] ";
            spans.push(Span::styled("--", pal.control_border));
            spans.push(Span::styled(label, pal.control_badge));
            let end_x = start_x.saturating_add(display_width(label) as u16).min(max_x);
            if start_x < end_x {
                control_hit = Some((start_x, end_x));
            }
        } else if info.is_some_and(|s| s.alive) {
            let label = " [Click / Ctrl-g c: Take Control] ";
            spans.push(Span::styled("--", pal.border));
            spans.push(Span::styled(label, pal.pill_fg));
            let end_x = start_x.saturating_add(display_width(label) as u16).min(max_x);
            if start_x < end_x {
                control_hit = Some((start_x, end_x));
            }
        }
    }
    (Line::from(spans), control_hit)
}

pub fn pane_title_bottom(
    app: &App,
    info: Option<&SessionInfo>,
    outer: ratatui::layout::Rect,
    is_focused: bool,
) -> Line<'static> {
    pane_bottom_parts(app, info, outer, is_focused).0
}

pub fn pane_control_hit(
    app: &App,
    info: Option<&SessionInfo>,
    outer: ratatui::layout::Rect,
    is_focused: bool,
) -> Option<(u16, u16)> {
    pane_bottom_parts(app, info, outer, is_focused).1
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
        Phase::Controlled => "CONTROL ON / INPUT LIVE",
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
            "No input replay. Ctrl-g ! dismisses this error; ? shows keys.".into(),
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
    vec![
        target,
        format!(
            "FLEET: {alive}/{} | DIALOG: {dialogs} | BUSY: {busy} | STALL: {stalled} | IDLE: {idle} | DEAD: {dead}",
            app.sessions.len()
        ),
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
    parts.join(" | ")
}
