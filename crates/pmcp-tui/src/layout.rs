use ratatui::layout::Rect;

// The same plan as the tmux workspace (src/harness/terminal/layout.ts), extended for M2
// multi-pane layouts (Zoom, DualVertical, DualHorizontal, 2x2 Wall) and resizable dock/splits.
pub const MIN_COLS: u16 = 40;
pub const MIN_ROWS: u16 = 12;
const SPLIT_COLS: u16 = 120;
const SPLIT_ROWS: u16 = 32;
const COORDINATION_ROWS: u16 = 4;
pub const MIN_DOCK_COLS: u16 = 20;
pub const MAX_DOCK_COLS: u16 = 60;
pub const MIN_SPLIT_PCT: u16 = 25;
pub const MAX_SPLIT_PCT: u16 = 75;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    // Main left, dock right, coordination below.
    Split,
    // Full-width main; dock and coordination live on the management screen.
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
    pub main: Rect,
    pub panes: Vec<Rect>,
    pub dock: Option<Rect>,
    pub coordination: Option<Rect>,
    pub status: Rect,
}

fn split_panes(area: Rect, kind: LayoutKind, split_pct: u16) -> Vec<Rect> {
    let pct = split_pct.clamp(MIN_SPLIT_PCT, MAX_SPLIT_PCT);
    match kind {
        LayoutKind::Single | LayoutKind::Zoom => vec![area],
        LayoutKind::DualVertical if area.width >= 3 => {
            let left_w =
                ((area.width as u32 * pct as u32) / 100).clamp(1, (area.width - 2) as u32) as u16;
            let right_w = area.width.saturating_sub(left_w + 1);
            vec![
                Rect::new(area.x, area.y, left_w, area.height),
                Rect::new(area.x + left_w + 1, area.y, right_w, area.height),
            ]
        }
        LayoutKind::DualHorizontal if area.height >= 3 => {
            let top_h =
                ((area.height as u32 * pct as u32) / 100).clamp(1, (area.height - 2) as u32) as u16;
            let bot_h = area.height.saturating_sub(top_h + 1);
            vec![
                Rect::new(area.x, area.y, area.width, top_h),
                Rect::new(area.x, area.y + top_h + 1, area.width, bot_h),
            ]
        }
        LayoutKind::Wall if area.width >= 3 && area.height >= 3 => {
            let left_w = (area.width - 1) / 2;
            let right_w = area.width - left_w - 1;
            let top_h = (area.height - 1) / 2;
            let bot_h = area.height - top_h - 1;
            vec![
                Rect::new(area.x, area.y, left_w, top_h),
                Rect::new(area.x + left_w + 1, area.y, right_w, top_h),
                Rect::new(area.x, area.y + top_h + 1, left_w, bot_h),
                Rect::new(area.x + left_w + 1, area.y + top_h + 1, right_w, bot_h),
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
    let content = rows - 1;
    let status = Rect::new(0, content, cols, 1);
    if config.kind == LayoutKind::Zoom {
        let full = Rect::new(0, 0, cols, content);
        return Ok(Plan {
            mode: Mode::Compact,
            main: full,
            panes: vec![full],
            dock: None,
            coordination: None,
            status,
        });
    }
    if cols < SPLIT_COLS || rows < SPLIT_ROWS {
        let area = Rect::new(0, 0, cols, content);
        let panes = split_panes(area, config.kind, config.split_pct);
        return Ok(Plan {
            mode: Mode::Compact,
            main: panes[0],
            panes,
            dock: None,
            coordination: None,
            status,
        });
    }
    let default_dock = (cols / 4).clamp(28, 40);
    let dock_cols = config
        .dock_cols
        .unwrap_or(default_dock)
        .clamp(MIN_DOCK_COLS, MAX_DOCK_COLS)
        .min(cols.saturating_sub(20));
    let main_cols = cols - dock_cols - 1;
    let native_rows = content - COORDINATION_ROWS - 1;
    let area = Rect::new(0, 0, main_cols, native_rows);
    let panes = split_panes(area, config.kind, config.split_pct);
    Ok(Plan {
        mode: Mode::Split,
        main: panes[0],
        panes,
        dock: Some(Rect::new(main_cols + 1, 0, dock_cols, native_rows)),
        coordination: Some(Rect::new(0, native_rows + 1, cols, COORDINATION_ROWS)),
        status,
    })
}

pub fn plan(cols: u16, rows: u16) -> Result<Plan, String> {
    plan_with(cols, rows, LayoutConfig::default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_and_compact_match_the_tmux_plan() {
        let p = plan(160, 48).unwrap();
        assert_eq!(p.mode, Mode::Split);
        assert_eq!(p.main, Rect::new(0, 0, 119, 42));
        assert_eq!(p.dock, Some(Rect::new(120, 0, 40, 42)));
        assert_eq!(p.coordination, Some(Rect::new(0, 43, 160, 4)));
        assert_eq!(p.status, Rect::new(0, 47, 160, 1));
        // A quarter of 120 is 30, inside the 28..40 band.
        assert_eq!(plan(120, 32).unwrap().dock, Some(Rect::new(90, 0, 30, 26)));
        let c = plan(100, 30).unwrap();
        assert_eq!((c.mode, c.main), (Mode::Compact, Rect::new(0, 0, 100, 29)));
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
        assert!(zoom.dock.is_none() && zoom.coordination.is_none());
        assert_eq!(zoom.panes, vec![Rect::new(0, 0, 160, 47)]);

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
        assert_eq!(dual_v.panes[0].width + 1 + dual_v.panes[1].width, 119);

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
        assert_eq!(dual_h.panes[0].height + 1 + dual_h.panes[1].height, 42);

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
