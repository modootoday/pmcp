use crate::approval::approval_lines;
use crate::keys::HELP_LINES;
use crate::layout::{LayoutKind, Mode, plan_with};
use crate::screen::ScreenView;
use crate::state::{App, Panel, Phase};
use crate::summary::{coordination_lines, dock_lines, dock_styled_lines, status_line};
use crate::sysmon::render_lines as sysmon_lines;
use crate::theme::palette;
use ratatui::Frame;
use ratatui::layout::Rect;
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::Line;
use ratatui::widgets::{Paragraph, Wrap};
use std::time::{SystemTime, UNIX_EPOCH};

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

fn lines(text: Vec<String>, area: Rect) -> Paragraph<'static> {
    let rows: Vec<Line> = text
        .into_iter()
        .take(area.height as usize)
        .map(Line::from)
        .collect();
    Paragraph::new(rows)
}

fn border_style(app: &App) -> Style {
    let pal = palette(app.theme);
    if app.phase == Phase::Controlled {
        pal.controlled
    } else if app
        .target_info()
        .is_some_and(|s| s.alive && s.status == "dialog")
    {
        pal.dialog
    } else {
        pal.border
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
        None => frame.render_widget(lines(vec![msg], area), area),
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
    let overlay_rect = match (p.panes.first(), p.panes.last()) {
        (Some(first), Some(last)) => Rect::new(
            first.x,
            first.y,
            (last.x + last.width).saturating_sub(first.x),
            (last.y + last.height).saturating_sub(first.y),
        ),
        _ => p.main,
    };
    let management = app.panel == Panel::Management && p.mode == Mode::Compact;
    if management {
        let mut text = dock_lines(app);
        text.push(String::new());
        text.extend(coordination_lines(app));
        frame.render_widget(lines(text, overlay_rect), overlay_rect);
    } else if app.panel == Panel::ApprovalQueue {
        frame.render_widget(lines(approval_lines(app, now), overlay_rect), overlay_rect);
    } else if app.panel == Panel::Help {
        let help: Vec<String> = HELP_LINES.iter().map(|s| (*s).to_string()).collect();
        frame.render_widget(lines(help, overlay_rect), overlay_rect);
    } else if app.panel == Panel::CopyMode
        && let Some(cm) = &app.copy_mode
    {
        let name = app
            .target_info()
            .map(|s| s.name.as_str())
            .unwrap_or("session");
        let styled = cm.render_lines(name, overlay_rect.height as usize);
        frame.render_widget(Paragraph::new(styled), overlay_rect);
    } else if app.panel == Panel::Palette
        && let Some(p) = &app.palette
    {
        let styled = p.render_lines(&app.sessions, overlay_rect.height as usize);
        frame.render_widget(Paragraph::new(styled), overlay_rect);
    } else if app.panel == Panel::SwapModal
        && let Some(sw) = &app.swap_modal
    {
        frame.render_widget(Paragraph::new(sw.render_lines()), overlay_rect);
    } else if app.panel == Panel::SpawnModal
        && let Some(sp) = &app.spawn_modal
    {
        frame.render_widget(Paragraph::new(sp.render_lines()), overlay_rect);
    } else if app.panel == Panel::LifecycleMenu
        && let Some(lc) = &app.lifecycle_modal
    {
        frame.render_widget(Paragraph::new(lc.render_lines()), overlay_rect);
    } else if app.panel == Panel::GitDiff {
        let diff_rows: Vec<Line> = app
            .git_diff
            .iter()
            .skip(app.git_diff_top)
            .take(overlay_rect.height as usize)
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
                Line::from(ratatui::text::Span::styled(l.clone(), st))
            })
            .collect();
        frame.render_widget(Paragraph::new(diff_rows), overlay_rect);
    } else if app.panel == Panel::SystemMonitor {
        let rows = sysmon_lines(app.sysmon.as_ref(), &app.sysmon_history, app.sysmon_selected);
        frame.render_widget(lines(rows, overlay_rect), overlay_rect);
    } else if app.panel == Panel::History {
        let page = app.history.iter().skip(app.history_top).cloned().collect();
        frame.render_widget(lines(page, overlay_rect), overlay_rect);
    } else if app.panel == Panel::Mailbox {
        frame.render_widget(lines(app.mailbox_display(), overlay_rect), overlay_rect);
    } else {
        draw_panes(frame, app, &p.panes);
    }

    let bstyle = border_style(app);
    if let Some(dock) = p.dock {
        let rule = Rect::new(dock.x - 1, dock.y, 1, dock.height);
        frame.render_widget(
            lines(vec!["│".into(); rule.height as usize], rule).style(bstyle),
            rule,
        );
        let styled: Vec<Line> = dock_styled_lines(app, now, dock.height as usize)
            .into_iter()
            .take(dock.height as usize)
            .collect();
        frame.render_widget(Paragraph::new(styled), dock);
    }
    if let Some(c) = p.coordination {
        let rule = Rect::new(c.x, c.y - 1, c.width, 1);
        frame.render_widget(
            Paragraph::new("─".repeat(rule.width as usize)).style(bstyle),
            rule,
        );
        frame.render_widget(lines(coordination_lines(app), c), c);
    }
    let status =
        Paragraph::new(status_line(app)).style(Style::default().add_modifier(Modifier::REVERSED));
    frame.render_widget(status, p.status);
}

fn draw_panes(frame: &mut Frame, app: &App, panes: &[Rect]) {
    let bstyle = border_style(app);
    match app.layout.kind {
        LayoutKind::Single | LayoutKind::Zoom => {
            render_parser_or_msg(frame, app.parser.as_ref(), no_target(app), panes[0]);
        }
        LayoutKind::DualVertical | LayoutKind::DualHorizontal if panes.len() >= 2 => {
            let focused_idx = app.focused_slot.min(1);
            let other_idx = 1 - focused_idx;
            render_parser_or_msg(
                frame,
                app.parser.as_ref(),
                no_target(app),
                panes[focused_idx],
            );
            let secondary = app.extra_slots.first().map(|s| &s.parser);
            render_parser_or_msg(
                frame,
                secondary,
                "No secondary session.".into(),
                panes[other_idx],
            );
            if app.layout.kind == LayoutKind::DualVertical {
                let rule = Rect::new(panes[0].x + panes[0].width, panes[0].y, 1, panes[0].height);
                frame.render_widget(
                    lines(vec!["│".into(); rule.height as usize], rule).style(bstyle),
                    rule,
                );
            } else {
                let rule = Rect::new(panes[0].x, panes[0].y + panes[0].height, panes[0].width, 1);
                frame.render_widget(
                    Paragraph::new("─".repeat(rule.width as usize)).style(bstyle),
                    rule,
                );
            }
        }
        LayoutKind::Wall if panes.len() >= 4 => {
            let wall = app.wall_sessions();
            for (idx, rect) in panes.iter().take(4).enumerate() {
                if let Some(s) = wall.get(idx) {
                    let parser = if app.target.as_ref() == Some(&s.id) {
                        app.parser.as_ref()
                    } else {
                        app.extra_slots
                            .iter()
                            .find(|slot| slot.id == s.id)
                            .map(|slot| &slot.parser)
                    };
                    render_parser_or_msg(frame, parser, format!("Connecting {}...", s.name), *rect);
                } else {
                    frame.render_widget(lines(vec!["(empty tile)".into()], *rect), *rect);
                }
            }
            let vrule = Rect::new(
                panes[0].x + panes[0].width,
                panes[0].y,
                1,
                panes[0].height + 1 + panes[2].height,
            );
            frame.render_widget(
                lines(vec!["│".into(); vrule.height as usize], vrule).style(bstyle),
                vrule,
            );
            let hrule = Rect::new(
                panes[0].x,
                panes[0].y + panes[0].height,
                panes[0].width + 1 + panes[1].width,
                1,
            );
            frame.render_widget(
                Paragraph::new("─".repeat(hrule.width as usize)).style(bstyle),
                hrule,
            );
        }
        _ => {
            render_parser_or_msg(frame, app.parser.as_ref(), no_target(app), panes[0]);
        }
    }
}

fn no_target(app: &App) -> String {
    match app.target_info() {
        Some(s) if !s.alive => format!("{} has exited. Ctrl-g m returns to main.", s.name),
        _ if app.sessions.is_empty() => "No sessions on this pmcp-pty host yet.".into(),
        _ => "Connecting to the session...".into(),
    }
}
