use crate::approval::approval_lines;
use crate::keys::HELP_LINES;
use crate::layout::{LayoutKind, Mode, centered_rect, dock_sections, pane_inner, plan_with};
use crate::screen::ScreenView;
use crate::state::{App, Panel, Phase, SessionInfo};
use crate::summary::{
    bottom_bar_line, compact_tab_strip, coordination_lines, display_width, dock_fleet_view,
    dock_lines, pane_title_bottom, pane_title_top, safe, top_bar_line,
};
use crate::sysmon::draw_sysmon;
use crate::theme::{Glyphs, GroupBy, ThemeKind, border_set, palette_with};
use ratatui::Frame;
use ratatui::layout::Rect;
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, Borders, Clear, Paragraph, Wrap};
use std::time::{SystemTime, UNIX_EPOCH};

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

fn lines_para(text: Vec<String>, area: Rect) -> Paragraph<'static> {
    let rows: Vec<Line> = text
        .into_iter()
        .take(area.height as usize)
        .map(Line::from)
        .collect();
    Paragraph::new(rows)
}

fn fill_row(frame: &mut Frame, area: Rect, line: Line<'static>, bg: Style) {
    let blank = " ".repeat(area.width as usize);
    frame.render_widget(Paragraph::new(blank).style(bg), area);
    frame.render_widget(Paragraph::new(line).style(bg), area);
}

fn pane_border_style(
    app: &App,
    info: Option<&SessionInfo>,
    is_focused: bool,
) -> (bool, Style) {
    let pal = palette_with(app.theme, app.no_color);
    if is_focused && app.panel == Panel::CopyMode {
        (false, pal.copy_border)
    } else if is_focused && app.phase == Phase::Controlled {
        (true, pal.control_border)
    } else if info.is_some_and(|s| s.alive && s.status == "dialog") {
        (true, pal.dialog_border)
    } else if is_focused {
        (false, pal.observe_border)
    } else {
        (false, pal.muted)
    }
}

fn render_parser_or_msg(
    frame: &mut Frame,
    parser: Option<&vt100::Parser>,
    msg: String,
    area: Rect,
) {
    match parser {
        Some(p) => frame.render_widget(ScreenView { screen: p.screen() }, area),
        None => frame.render_widget(lines_para(vec![msg], area), area),
    }
}

pub fn draw(frame: &mut Frame, app: &App) {
    let area = frame.area();
    let p = match plan_with(area.width, area.height, app.layout) {
        Ok(p) => p,
        Err(why) => {
            frame.render_widget(Paragraph::new(why).wrap(Wrap { trim: true }), area);
            return;
        }
    };
    let now = now_ms();
    let pal = palette_with(app.theme, app.no_color);
    let g = Glyphs::for_ascii(app.ascii_borders);

    // 1. 1-line top global telemetry bar.
    let (top_line, _) = top_bar_line(app, now);
    fill_row(frame, p.top_bar, top_line, pal.bar_bg);

    // 2. Narrow (<120 cols) 1-line top tab strip (including slot 0 MAIN).
    if let Some(strip) = p.tab_strip {
        let (strip_line, _) = compact_tab_strip(app);
        fill_row(frame, strip, strip_line, pal.bar_bg);
    }

    // 3. Framed panes with embedded top/bottom state titles and inner VT100 canvas.
    draw_panes(frame, app, &p.panes, now);

    // 4. Unified FLEET sidebar + compact LIVE EVENTS box.
    if let Some(dock) = p.dock {
        let (fleet_outer, events_outer) = dock_sections(dock);
        let fleet_inner = pane_inner(fleet_outer);
        let fleet_count = app.fleet_order().len();
        let filter_tag = if app.dock_active_only {
            " [ACTIVE]"
        } else {
            match app.group_by {
                GroupBy::Status => "",
                GroupBy::Team => " [TEAM]",
                GroupBy::Runtime => " [RT]",
            }
        };
        let fleet_title = format!(
            " FLEET ({fleet_count}){filter_tag} -- [Alt+{}/{}] ",
            g.arrow_up, g.arrow_down
        );
        let fleet_block = Block::default()
            .borders(Borders::ALL)
            .border_set(border_set(false, app.ascii_borders))
            .border_style(pal.border)
            .title(Span::styled(fleet_title, pal.header));
        frame.render_widget(fleet_block, fleet_outer);
        let (styled, _) = dock_fleet_view(
            app,
            now,
            fleet_inner.height as usize,
            fleet_inner.width as usize,
        );
        frame.render_widget(Paragraph::new(styled), fleet_inner);

        if let Some(ev_outer) = events_outer {
            let ev_inner = pane_inner(ev_outer);
            let ev_block = Block::default()
                .borders(Borders::ALL)
                .border_set(border_set(false, app.ascii_borders))
                .border_style(pal.border)
                .title(Span::styled(" LIVE EVENTS ", pal.muted));
            frame.render_widget(ev_block, ev_outer);
            let max_ev = ev_inner.height as usize;
            let mut ev_rows: Vec<Line<'static>> = app
                .event_ticker
                .iter()
                .rev()
                .take(max_ev)
                .rev()
                .map(|m| {
                    Line::from(Span::styled(
                        safe(m)
                            .chars()
                            .take(ev_inner.width as usize)
                            .collect::<String>(),
                        pal.muted,
                    ))
                })
                .collect();
            if ev_rows.is_empty() {
                let empty_msg: String = "No live events yet."
                    .chars()
                    .take(ev_inner.width as usize)
                    .collect();
                ev_rows.push(Line::from(Span::styled(empty_msg, pal.muted)));
            }
            frame.render_widget(Paragraph::new(ev_rows), ev_inner);
        }
    }

    // 5. 1-line bottom clickable contextual hint bar (or live prefix guide).
    let (bot_line, _) = bottom_bar_line(app);
    let bot_bg = if app.keys.is_armed() {
        pal.prefix_bg
    } else {
        pal.bar_bg
    };
    fill_row(frame, p.bottom_bar, bot_line, bot_bg);

    // 6. Modals, overlays & non-blocking failure toast.
    let body_top = p.main.y;
    let body_rect = Rect::new(
        0,
        body_top,
        area.width,
        area.height.saturating_sub(body_top + 1),
    );
    draw_panel_overlay(frame, app, body_rect, &p.panes, p.mode, now);

    if let Some(f) = &app.failure
        && app.panel == Panel::Native
        && p.main.width >= 30
        && p.main.height >= 6
    {
        let toast_w = p.main.width.saturating_sub(4).min(88);
        let toast = Rect::new(p.main.x + 2, p.main.y + p.main.height - 5, toast_w, 4);
        clear_modal_edges(frame, toast);
        frame.render_widget(Clear, toast);
        let blk = Block::default()
            .borders(Borders::ALL)
            .border_set(border_set(true, app.ascii_borders))
            .border_style(pal.stall)
            .style(pal.modal_bg)
            .title(Span::styled(
                format!(" ERROR {} ({}) ", safe(&f.code), safe(&f.action)),
                pal.dialog_urgent,
            ))
            .title_bottom(Line::from(Span::styled(
                " [Ctrl-g !: dismiss | ?: keys] ",
                pal.muted,
            )));
        let inner_t = pane_inner(toast);
        frame.render_widget(blk, toast);
        frame.render_widget(
            Paragraph::new(safe(&f.hint)).wrap(Wrap { trim: true }),
            inner_t,
        );
    }
}

fn draw_panes(frame: &mut Frame, app: &App, panes: &[Rect], now: u64) {
    let focused_idx = match app.layout.kind {
        LayoutKind::DualVertical | LayoutKind::DualHorizontal => {
            app.focused_slot.min(panes.len().saturating_sub(1))
        }
        _ => 0,
    };
    match app.layout.kind {
        LayoutKind::Single | LayoutKind::Zoom => {
            let outer = panes[0];
            let info = app.target_info();
            draw_framed_pane(
                frame,
                app,
                outer,
                info,
                None,
                true,
                app.parser.as_ref(),
                no_target(app),
                now,
            );
        }
        LayoutKind::DualVertical | LayoutKind::DualHorizontal if panes.len() >= 2 => {
            let other_idx = 1 - focused_idx;
            draw_framed_pane(
                frame,
                app,
                panes[focused_idx],
                app.target_info(),
                None,
                true,
                app.parser.as_ref(),
                no_target(app),
                now,
            );
            let sec_info = app
                .extra_slots
                .first()
                .and_then(|slot| app.sessions.iter().find(|s| s.id == slot.id));
            let secondary = app.extra_slots.first().map(|s| &s.parser);
            draw_framed_pane(
                frame,
                app,
                panes[other_idx],
                sec_info,
                None,
                false,
                secondary,
                "No secondary session.".into(),
                now,
            );
        }
        LayoutKind::Wall if panes.len() >= 4 => {
            let wall = app.wall_sessions();
            for (idx, rect) in panes.iter().take(4).enumerate() {
                if let Some(s) = wall.get(idx) {
                    let is_focused = app.target.as_ref() == Some(&s.id);
                    let parser = if is_focused {
                        app.parser.as_ref()
                    } else {
                        app.extra_slots
                            .iter()
                            .find(|slot| slot.id == s.id)
                            .map(|slot| &slot.parser)
                    };
                    draw_framed_pane(
                        frame,
                        app,
                        *rect,
                        Some(s),
                        Some(idx + 1),
                        is_focused,
                        parser,
                        format!("Connecting {}...", s.name),
                        now,
                    );
                } else {
                    draw_framed_pane(
                        frame,
                        app,
                        *rect,
                        None,
                        Some(idx + 1),
                        false,
                        None,
                        "(empty tile)".into(),
                        now,
                    );
                }
            }
        }
        _ => {
            draw_framed_pane(
                frame,
                app,
                panes[0],
                app.target_info(),
                None,
                true,
                app.parser.as_ref(),
                no_target(app),
                now,
            );
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_framed_pane(
    frame: &mut Frame,
    app: &App,
    outer: Rect,
    info: Option<&SessionInfo>,
    slot_num: Option<usize>,
    is_focused: bool,
    parser: Option<&vt100::Parser>,
    fallback: String,
    now: u64,
) {
    let (heavy, bstyle) = pane_border_style(app, info, is_focused);
    let block = Block::default()
        .borders(Borders::ALL)
        .border_set(border_set(heavy, app.ascii_borders))
        .border_style(bstyle)
        .title(pane_title_top(app, info, slot_num, is_focused, now))
        .title_bottom(pane_title_bottom(app, info, outer, is_focused));
    frame.render_widget(block, outer);

    let inner = pane_inner(outer);
    if is_focused && app.panel == Panel::CopyMode && let Some(cm) = &app.copy_mode {
        let name = info.map(|s| s.name.as_str()).unwrap_or("session");
        let styled = cm.render_lines(name, inner.height as usize);
        frame.render_widget(Paragraph::new(styled), inner);
    } else {
        render_parser_or_msg(frame, parser, fallback, inner);
    }
}

fn clear_modal_edges(frame: &mut Frame, rect: Rect) {
    let area = frame.area();
    let buf = frame.buffer_mut();
    let y_end = (rect.y + rect.height).min(area.y + area.height);
    let right_edge = rect.x + rect.width;
    let max_x = area.x + area.width;
    for y in rect.y..y_end {
        if rect.x > area.x && display_width(buf[(rect.x - 1, y)].symbol()) > 1 {
            buf[(rect.x - 1, y)].set_symbol(" ");
        }
        if right_edge < max_x
            && rect.width > 0
            && display_width(buf[(right_edge - 1, y)].symbol()) > 1
        {
            buf[(right_edge, y)].set_symbol(" ");
        }
    }
}

fn dim_backdrop(frame: &mut Frame, area: Rect) {
    let buf = frame.buffer_mut();
    for y in area.y..area.y + area.height {
        for x in area.x..area.x + area.width {
            let cell = &mut buf[(x, y)];
            cell.set_style(cell.style().add_modifier(Modifier::DIM));
        }
    }
}

fn draw_panel_overlay(
    frame: &mut Frame,
    app: &App,
    body_rect: Rect,
    panes: &[Rect],
    mode: Mode,
    now: u64,
) {
    let pal = palette_with(app.theme, app.no_color);
    if matches!(app.panel, Panel::Native | Panel::CopyMode) {
        return;
    }
    if app.panel == Panel::SystemMonitor {
        frame.render_widget(Clear, body_rect);
        if !app.no_color {
            let bg = " ".repeat(body_rect.width as usize);
            for row in body_rect.y..body_rect.y + body_rect.height {
                frame.render_widget(
                    Paragraph::new(bg.as_str()).style(pal.modal_bg),
                    Rect::new(body_rect.x, row, body_rect.width, 1),
                );
            }
        }
        draw_sysmon(frame, app, body_rect, now);
        return;
    }

    if app.panel == Panel::Management && mode != Mode::Compact && panes.is_empty() {
        return;
    }

    if !app.no_color && app.theme != ThemeKind::HighContrast {
        dim_backdrop(frame, body_rect);
    }

    let (pct_w, pct_h, min_w, min_h) = match app.panel {
        Panel::SwapModal | Panel::SpawnModal | Panel::LifecycleMenu | Panel::Palette => {
            (72, 62, 54, 14)
        }
        _ => (84, 78, 60, 16),
    };
    let modal = centered_rect(pct_w, pct_h, min_w, min_h, body_rect);
    clear_modal_edges(frame, modal);
    frame.render_widget(Clear, modal);

    let (title, accent) = match app.panel {
        Panel::ApprovalQueue => (" APPROVAL QUEUE ", pal.dialog_border),
        Panel::Help => (" KEYMAP & ACCESSIBILITY HELP ", pal.busy),
        Panel::Palette => (" COMMAND PALETTE ", pal.busy),
        Panel::SwapModal => (" SWAP PROVIDER ", pal.dialog_border),
        Panel::SpawnModal => (" SPAWN WORKER ", pal.control_border),
        Panel::LifecycleMenu => (" WORKER LIFECYCLE ", pal.dialog_border),
        Panel::GitDiff => (" INLINE GIT DIFF ", pal.busy),
        Panel::History => (" OWNED HISTORY ", pal.busy),
        Panel::Mailbox => (" MAILBOX ", pal.busy),
        Panel::Management => (" FLEET OVERVIEW ", pal.busy),
        Panel::Native | Panel::CopyMode | Panel::SystemMonitor => return,
    };
    let blk = Block::default()
        .borders(Borders::ALL)
        .border_set(border_set(false, app.ascii_borders))
        .border_style(accent)
        .style(pal.modal_bg)
        .title(Span::styled(title, pal.header))
        .title_bottom(Line::from(Span::styled(
            " [Esc / q: Close] ",
            pal.muted,
        )));
    frame.render_widget(blk, modal);
    let inner = pane_inner(modal);

    match app.panel {
        Panel::Management => {
            let mut text = dock_lines(app);
            text.push(String::new());
            text.extend(coordination_lines(app));
            frame.render_widget(lines_para(text, inner), inner);
        }
        Panel::ApprovalQueue => {
            frame.render_widget(lines_para(approval_lines(app, now), inner), inner);
        }
        Panel::Help => {
            let help: Vec<String> = HELP_LINES.iter().map(|s| (*s).to_string()).collect();
            frame.render_widget(lines_para(help, inner), inner);
        }
        Panel::Palette => {
            if let Some(p) = &app.palette {
                let styled = p.render_lines(&app.sessions, inner.height as usize);
                frame.render_widget(Paragraph::new(styled), inner);
            }
        }
        Panel::SwapModal => {
            if let Some(sw) = &app.swap_modal {
                frame.render_widget(Paragraph::new(sw.render_lines()), inner);
            }
        }
        Panel::SpawnModal => {
            if let Some(sp) = &app.spawn_modal {
                frame.render_widget(Paragraph::new(sp.render_lines()), inner);
            }
        }
        Panel::LifecycleMenu => {
            if let Some(lc) = &app.lifecycle_modal {
                frame.render_widget(Paragraph::new(lc.render_lines()), inner);
            }
        }
        Panel::GitDiff => {
            let diff_rows: Vec<Line> = app
                .git_diff
                .iter()
                .skip(app.git_diff_top)
                .take(inner.height as usize)
                .map(|l| {
                    let st = if l.starts_with('+') && !l.starts_with("+++") {
                        Style::default().fg(Color::Green)
                    } else if l.starts_with('-') && !l.starts_with("---") {
                        Style::default().fg(Color::Red)
                    } else if l.starts_with("@@") {
                        Style::default().fg(Color::Cyan)
                    } else {
                        Style::default()
                    };
                    Line::from(Span::styled(l.clone(), st))
                })
                .collect();
            frame.render_widget(Paragraph::new(diff_rows), inner);
        }
        Panel::History => {
            let page = app.history.iter().skip(app.history_top).cloned().collect();
            frame.render_widget(lines_para(page, inner), inner);
        }
        Panel::Mailbox => {
            frame.render_widget(lines_para(app.mailbox_display(), inner), inner);
        }
        Panel::Native | Panel::CopyMode | Panel::SystemMonitor => {}
    }
}

fn no_target(app: &App) -> String {
    match app.target_info() {
        Some(s) if !s.alive => format!("{} has exited. Ctrl-g m / Alt+0 returns to main.", s.name),
        _ if app.sessions.is_empty() => "No sessions on this pmcp-pty host yet.".into(),
        _ => "Connecting to the session...".into(),
    }
}
