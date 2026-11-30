use ratatui::layout::Rect;

pub const MIN_COLS: u16 = 40;
pub const MIN_ROWS: u16 = 12;
const SPLIT_COLS: u16 = 120;
const SPLIT_ROWS: u16 = 32;
pub const MIN_DOCK_COLS: u16 = 20;
pub const MAX_DOCK_COLS: u16 = 60;
pub const MIN_SPLIT_PCT: u16 = 25;
pub const MAX_SPLIT_PCT: u16 = 75;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Split,
    Compact,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum LayoutKind {
    #[default]
    Single,
    Zoom,
    DualVertical,
    DualHorizontal,
    Wall,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LayoutConfig {
    pub kind: LayoutKind,
    pub dock_cols: Option<u16>,
    pub split_pct: u16,
}

impl Default for LayoutConfig {
    fn default() -> Self {
        Self {
            kind: LayoutKind::Single,
            dock_cols: None,
            split_pct: 50,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plan {
    pub mode: Mode,
    pub top_bar: Rect,
    pub tab_strip: Option<Rect>,
    pub main: Rect,
    pub panes: Vec<Rect>,
    pub dock: Option<Rect>,
    pub bottom_bar: Rect,
}

pub fn pane_inner(outer: Rect) -> Rect {
    if outer.width >= 4 && outer.height >= 4 {
        Rect::new(outer.x + 1, outer.y + 1, outer.width - 2, outer.height - 2)
    } else {
        outer
    }
}

pub fn centered_rect(pct_w: u16, pct_h: u16, min_w: u16, min_h: u16, area: Rect) -> Rect {
    let target_w = ((area.width as u32 * pct_w as u32) / 100) as u16;
    let w = target_w.max(min_w).min(area.width.saturating_sub(2).max(1));
    let target_h = ((area.height as u32 * pct_h as u32) / 100) as u16;
    let h = target_h
        .max(min_h)
        .min(area.height.saturating_sub(2).max(1));
    let x = area.x + area.width.saturating_sub(w) / 2;
    let y = area.y + area.height.saturating_sub(h) / 2;
    Rect::new(x, y, w, h)
}

pub fn large_modal_inner(cols: u16, rows: u16, compact: bool) -> Rect {
    let body_y = if compact { 2 } else { 1 };
    let body = Rect::new(0, body_y, cols, rows.saturating_sub(body_y + 1));
    pane_inner(centered_rect(84, 78, 60, 16, body))
}

pub fn failure_toast_rect(main: Rect) -> Option<Rect> {
    if main.width < 30 || main.height < 6 {
        return None;
    }
    let toast_w = main.width.saturating_sub(4).min(88);
    Some(Rect::new(main.x + 2, main.y + main.height - 5, toast_w, 4))
}

pub fn dock_sections(dock: Rect) -> (Rect, Option<Rect>) {
    if dock.height >= 16 {
        let ev_h = 5u16;
        let fleet_h = dock.height - ev_h;
        (
            Rect::new(dock.x, dock.y, dock.width, fleet_h),
            Some(Rect::new(dock.x, dock.y + fleet_h, dock.width, ev_h)),
        )
    } else {
        (dock, None)
    }
}

fn split_panes(area: Rect, kind: LayoutKind, split_pct: u16) -> Vec<Rect> {
    let pct = split_pct.clamp(MIN_SPLIT_PCT, MAX_SPLIT_PCT);
    match kind {
        LayoutKind::Single | LayoutKind::Zoom => vec![area],
        LayoutKind::DualVertical if area.width >= 8 => {
            let left_w =
                ((area.width as u32 * pct as u32) / 100).clamp(4, (area.width - 4) as u32) as u16;
            let right_w = area.width.saturating_sub(left_w);
            vec![
                Rect::new(area.x, area.y, left_w, area.height),
                Rect::new(area.x + left_w, area.y, right_w, area.height),
            ]
        }
        LayoutKind::DualHorizontal if area.height >= 8 => {
            let top_h =
                ((area.height as u32 * pct as u32) / 100).clamp(4, (area.height - 4) as u32) as u16;
            let bot_h = area.height.saturating_sub(top_h);
            vec![
                Rect::new(area.x, area.y, area.width, top_h),
                Rect::new(area.x, area.y + top_h, area.width, bot_h),
            ]
        }
        LayoutKind::Wall if area.width >= 8 && area.height >= 8 => {
            let left_w = area.width / 2;
            let right_w = area.width - left_w;
            let top_h = area.height / 2;
            let bot_h = area.height - top_h;
            vec![
                Rect::new(area.x, area.y, left_w, top_h),
                Rect::new(area.x + left_w, area.y, right_w, top_h),
                Rect::new(area.x, area.y + top_h, left_w, bot_h),
                Rect::new(area.x + left_w, area.y + top_h, right_w, bot_h),
            ]
        }
        _ => vec![area],
    }
}

pub fn plan_with(cols: u16, rows: u16, config: LayoutConfig) -> Result<Plan, String> {
    if cols < MIN_COLS || rows < MIN_ROWS {
        return Err(format!(
            "terminal is {cols}x{rows}; the workspace needs at least {MIN_COLS}x{MIN_ROWS}"
        ));
    }
    let top_bar = Rect::new(0, 0, cols, 1);
    let bottom_bar = Rect::new(0, rows - 1, cols, 1);
    let body_y = 1u16;
    let body_h = rows - 2;

    if config.kind == LayoutKind::Zoom {
        let full = Rect::new(0, body_y, cols, body_h);
        return Ok(Plan {
            mode: Mode::Compact,
            top_bar,
            tab_strip: None,
            main: full,
            panes: vec![full],
            dock: None,
            bottom_bar,
        });
    }
    if cols < SPLIT_COLS || rows < SPLIT_ROWS {
        let (tab_strip, pane_y, pane_h) = if cols < SPLIT_COLS && config.kind != LayoutKind::Wall {
            (Some(Rect::new(0, 1, cols, 1)), 2, body_h.saturating_sub(1))
        } else {
            (None, body_y, body_h)
        };
        let area = Rect::new(0, pane_y, cols, pane_h);
        let panes = split_panes(area, config.kind, config.split_pct);
        return Ok(Plan {
            mode: Mode::Compact,
            top_bar,
            tab_strip,
            main: panes[0],
            panes,
            dock: None,
            bottom_bar,
        });
    }
    let default_dock = (cols / 4).clamp(28, 40);
    let dock_cols = config
        .dock_cols
        .unwrap_or(default_dock)
        .clamp(MIN_DOCK_COLS, MAX_DOCK_COLS)
        .min(cols.saturating_sub(20));
    let main_cols = cols - dock_cols;
    let area = Rect::new(0, body_y, main_cols, body_h);
    let panes = split_panes(area, config.kind, config.split_pct);
    Ok(Plan {
        mode: Mode::Split,
        top_bar,
        tab_strip: None,
        main: panes[0],
        panes,
        dock: Some(Rect::new(main_cols, body_y, dock_cols, body_h)),
        bottom_bar,
    })
}

pub fn plan(cols: u16, rows: u16) -> Result<Plan, String> {
    plan_with(cols, rows, LayoutConfig::default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_and_compact_match_m10_chrome_plan() {
        let p = plan(160, 48).unwrap();
        assert_eq!(p.mode, Mode::Split);
        assert_eq!(p.top_bar, Rect::new(0, 0, 160, 1));
        assert_eq!(p.tab_strip, None);
        assert_eq!(p.main, Rect::new(0, 1, 120, 46));
        assert_eq!(pane_inner(p.main), Rect::new(1, 2, 118, 44));
        assert_eq!(p.dock, Some(Rect::new(120, 1, 40, 46)));
        assert_eq!(p.bottom_bar, Rect::new(0, 47, 160, 1));

        // 120x32 split: quarter dock is 30, reclaiming +4 vertical rows over v0.42.1.
        let m = plan(120, 32).unwrap();
        assert_eq!(m.dock, Some(Rect::new(90, 1, 30, 30)));
        assert_eq!(pane_inner(m.main).height, 28);

        // Compact <120 collapses sidebar into a 1-line top tab strip while preserving >=80 col pane.
        let c = plan(100, 30).unwrap();
        assert_eq!(c.mode, Mode::Compact);
        assert_eq!(c.tab_strip, Some(Rect::new(0, 1, 100, 1)));
        assert_eq!(c.main, Rect::new(0, 2, 100, 27));
        assert!(pane_inner(c.main).width >= 80);
        assert!(plan(119, 48).unwrap().dock.is_none());
        assert!(plan(39, 12).is_err() && plan(40, 11).is_err() && plan(40, 12).is_ok());
    }

    #[test]
    fn zoom_dual_and_wall_layouts_compute_expected_panes() {
        let zoom = plan_with(
            160,
            48,
            LayoutConfig {
                kind: LayoutKind::Zoom,
                ..Default::default()
            },
        )
        .unwrap();
        assert!(zoom.dock.is_none() && zoom.tab_strip.is_none());
        assert_eq!(zoom.panes, vec![Rect::new(0, 1, 160, 46)]);

        let dual_v = plan_with(
            160,
            48,
            LayoutConfig {
                kind: LayoutKind::DualVertical,
                split_pct: 50,
                dock_cols: None,
            },
        )
        .unwrap();
        assert_eq!(dual_v.panes.len(), 2);
        assert_eq!(dual_v.panes[0].width + dual_v.panes[1].width, 120);

        let dual_h = plan_with(
            160,
            48,
            LayoutConfig {
                kind: LayoutKind::DualHorizontal,
                split_pct: 50,
                dock_cols: None,
            },
        )
        .unwrap();
        assert_eq!(dual_h.panes.len(), 2);
        assert_eq!(dual_h.panes[0].height + dual_h.panes[1].height, 46);

        let wall = plan_with(
            160,
            48,
            LayoutConfig {
                kind: LayoutKind::Wall,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(wall.panes.len(), 4);
    }
}
