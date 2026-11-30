use ratatui::style::{Color, Modifier, Style};
use ratatui::symbols::border;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ThemeKind {
    #[default]
    Dark,
    Light,
    HighContrast,
    Ansi16,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum GroupBy {
    #[default]
    Status,
    Team,
    Runtime,
}

impl ThemeKind {
    pub fn parse(raw: &str) -> Result<ThemeKind, String> {
        match raw {
            "dark" => Ok(ThemeKind::Dark),
            "light" => Ok(ThemeKind::Light),
            "high-contrast" => Ok(ThemeKind::HighContrast),
            "ansi16" => Ok(ThemeKind::Ansi16),
            other => Err(format!("unknown theme {other}")),
        }
    }

    pub fn next(self) -> ThemeKind {
        match self {
            ThemeKind::Dark => ThemeKind::Light,
            ThemeKind::Light => ThemeKind::HighContrast,
            ThemeKind::HighContrast => ThemeKind::Ansi16,
            ThemeKind::Ansi16 => ThemeKind::Dark,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            ThemeKind::Dark => "dark",
            ThemeKind::Light => "light",
            ThemeKind::HighContrast => "high-contrast",
            ThemeKind::Ansi16 => "ansi16",
        }
    }
}

impl GroupBy {
    pub fn parse(raw: &str) -> Result<GroupBy, String> {
        match raw {
            "status" => Ok(GroupBy::Status),
            "team" => Ok(GroupBy::Team),
            "runtime" => Ok(GroupBy::Runtime),
            other => Err(format!("unknown group-by {other}")),
        }
    }

    pub fn next(self) -> GroupBy {
        match self {
            GroupBy::Status => GroupBy::Team,
            GroupBy::Team => GroupBy::Runtime,
            GroupBy::Runtime => GroupBy::Status,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            GroupBy::Status => "status",
            GroupBy::Team => "team",
            GroupBy::Runtime => "runtime",
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Palette {
    pub observe_border: Style,
    pub control_border: Style,
    pub control_badge: Style,
    pub dialog_border: Style,
    pub dialog_urgent: Style,
    pub copy_border: Style,
    pub bar_bg: Style,
    pub bar_fg: Style,
    pub pill_bg: Style,
    pub pill_fg: Style,
    pub prefix_bg: Style,
    pub prefix_fg: Style,
    pub modal_bg: Style,
    pub backdrop: Style,
    pub active_row: Style,
    pub controlled: Style,
    pub dialog: Style,
    pub busy: Style,
    pub stall: Style,
    pub idle: Style,
    pub dead: Style,
    pub border: Style,
    pub muted: Style,
    pub header: Style,
}

#[derive(Clone, Copy, Debug)]
pub struct Glyphs {
    pub star: &'static str,
    pub busy: &'static str,
    pub idle: &'static str,
    pub dead: &'static str,
    pub fold_open: &'static str,
    pub fold_closed: &'static str,
    pub badge_l: &'static str,
    pub badge_r: &'static str,
    pub double_h: char,
    pub mid_dot: &'static str,
    pub arrow_up: &'static str,
    pub arrow_down: &'static str,
    pub focus_mark: &'static str,
    pub spark: [char; 8],
}

impl Glyphs {
    pub const fn for_ascii(ascii: bool) -> Self {
        if ascii {
            Self {
                star: "*",
                busy: "*",
                idle: "o",
                dead: "x",
                fold_open: "v",
                fold_closed: ">",
                badge_l: "[",
                badge_r: "]",
                double_h: '=',
                mid_dot: ".",
                arrow_up: "Up",
                arrow_down: "Dn",
                focus_mark: ">",
                spark: ['_', '.', '-', ':', '=', '+', '*', '#'],
            }
        } else {
            Self {
                star: "\u{2605}",
                busy: "●",
                idle: "○",
                dead: "×",
                fold_open: "▾",
                fold_closed: "▸",
                badge_l: "▌",
                badge_r: "▐",
                double_h: '═',
                mid_dot: "·",
                arrow_up: "↑",
                arrow_down: "↓",
                focus_mark: "▸",
                spark: ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'],
            }
        }
    }
}

pub fn border_set(heavy: bool, ascii: bool) -> border::Set<'static> {
    if ascii {
        if heavy {
            border::Set {
                top_left: "+",
                top_right: "+",
                bottom_left: "+",
                bottom_right: "+",
                vertical_left: "|",
                vertical_right: "|",
                horizontal_top: "=",
                horizontal_bottom: "=",
            }
        } else {
            border::Set {
                top_left: "+",
                top_right: "+",
                bottom_left: "+",
                bottom_right: "+",
                vertical_left: "|",
                vertical_right: "|",
                horizontal_top: "-",
                horizontal_bottom: "-",
            }
        }
    } else if heavy {
        border::THICK
    } else {
        border::ROUNDED
    }
}

fn strip_color(s: Style) -> Style {
    let mut out = Style::default();
    if s.add_modifier.contains(Modifier::BOLD) {
        out = out.add_modifier(Modifier::BOLD);
    }
    if s.add_modifier.contains(Modifier::REVERSED) {
        out = out.add_modifier(Modifier::REVERSED);
    }
    if s.add_modifier.contains(Modifier::UNDERLINED) {
        out = out.add_modifier(Modifier::UNDERLINED);
    }
    out
}

pub fn palette_with(kind: ThemeKind, no_color: bool) -> Palette {
    let base = palette(kind);
    if !no_color {
        return base;
    }
    Palette {
        observe_border: strip_color(base.observe_border),
        control_border: strip_color(base.control_border),
        control_badge: Style::default().add_modifier(Modifier::REVERSED | Modifier::BOLD),
        dialog_border: strip_color(base.dialog_border),
        dialog_urgent: Style::default().add_modifier(Modifier::REVERSED | Modifier::BOLD),
        copy_border: strip_color(base.copy_border),
        bar_bg: Style::default().add_modifier(Modifier::REVERSED),
        bar_fg: Style::default().add_modifier(Modifier::REVERSED | Modifier::BOLD),
        pill_bg: Style::default().add_modifier(Modifier::REVERSED),
        pill_fg: Style::default().add_modifier(Modifier::REVERSED | Modifier::BOLD),
        prefix_bg: Style::default().add_modifier(Modifier::REVERSED),
        prefix_fg: Style::default().add_modifier(Modifier::REVERSED | Modifier::BOLD),
        modal_bg: Style::default(),
        backdrop: Style::default(),
        active_row: Style::default().add_modifier(Modifier::REVERSED),
        controlled: strip_color(base.controlled),
        dialog: strip_color(base.dialog),
        busy: strip_color(base.busy),
        stall: strip_color(base.stall),
        idle: strip_color(base.idle),
        dead: strip_color(base.dead),
        border: strip_color(base.border),
        muted: strip_color(base.muted),
        header: strip_color(base.header),
    }
}

pub fn palette(kind: ThemeKind) -> Palette {
    match kind {
        ThemeKind::Dark => {
            let slate = Color::Rgb(75, 85, 99); // #4B5563
            let emerald = Color::Rgb(16, 185, 129); // #10B981
            let amber = Color::Rgb(245, 158, 11); // #F59E0B
            let crimson = Color::Rgb(239, 68, 68); // #EF4444
            let sky = Color::Rgb(56, 189, 248); // #38BDF8
            let chrome = Color::Rgb(31, 41, 55); // #1F2937
            let pill = Color::Rgb(55, 65, 81); // #374151
            let elevated = Color::Rgb(17, 24, 39); // #111827
            let dim_fg = Color::Rgb(156, 163, 175); // #9CA3AF
            Palette {
                observe_border: Style::default().fg(slate),
                control_border: Style::default().fg(emerald).add_modifier(Modifier::BOLD),
                control_badge: Style::default()
                    .fg(Color::Black)
                    .bg(emerald)
                    .add_modifier(Modifier::BOLD),
                dialog_border: Style::default().fg(amber).add_modifier(Modifier::BOLD),
                dialog_urgent: Style::default()
                    .fg(Color::White)
                    .bg(crimson)
                    .add_modifier(Modifier::BOLD),
                copy_border: Style::default().fg(sky).add_modifier(Modifier::BOLD),
                bar_bg: Style::default().bg(chrome).fg(Color::White),
                bar_fg: Style::default()
                    .bg(chrome)
                    .fg(Color::White)
                    .add_modifier(Modifier::BOLD),
                pill_bg: Style::default().bg(pill).fg(Color::White),
                pill_fg: Style::default()
                    .bg(pill)
                    .fg(sky)
                    .add_modifier(Modifier::BOLD),
                prefix_bg: Style::default().bg(amber).fg(Color::Black),
                prefix_fg: Style::default()
                    .bg(amber)
                    .fg(Color::Black)
                    .add_modifier(Modifier::BOLD),
                modal_bg: Style::default().bg(elevated).fg(Color::White),
                backdrop: Style::default().fg(slate).add_modifier(Modifier::DIM),
                active_row: Style::default().bg(Color::Rgb(30, 41, 59)),
                controlled: Style::default().fg(emerald).add_modifier(Modifier::BOLD),
                dialog: Style::default().fg(amber).add_modifier(Modifier::BOLD),
                busy: Style::default().fg(sky),
                stall: Style::default().fg(crimson).add_modifier(Modifier::BOLD),
                idle: Style::default().fg(emerald),
                dead: Style::default().fg(crimson).add_modifier(Modifier::DIM),
                border: Style::default().fg(slate),
                muted: Style::default().fg(dim_fg),
                header: Style::default()
                    .fg(Color::White)
                    .add_modifier(Modifier::BOLD),
            }
        }
        ThemeKind::Light => {
            let slate = Color::Rgb(100, 116, 139);
            let emerald = Color::Rgb(5, 150, 105);
            let amber = Color::Rgb(217, 119, 6);
            let crimson = Color::Rgb(220, 38, 38);
            let sky = Color::Rgb(2, 132, 199);
            let chrome = Color::Rgb(229, 231, 235);
            let pill = Color::Rgb(209, 213, 219);
            let elevated = Color::Rgb(249, 250, 251);
            Palette {
                observe_border: Style::default().fg(slate),
                control_border: Style::default().fg(emerald).add_modifier(Modifier::BOLD),
                control_badge: Style::default()
                    .fg(Color::White)
                    .bg(emerald)
                    .add_modifier(Modifier::BOLD),
                dialog_border: Style::default().fg(amber).add_modifier(Modifier::BOLD),
                dialog_urgent: Style::default()
                    .fg(Color::White)
                    .bg(crimson)
                    .add_modifier(Modifier::BOLD),
                copy_border: Style::default().fg(sky).add_modifier(Modifier::BOLD),
                bar_bg: Style::default().bg(chrome).fg(Color::Black),
                bar_fg: Style::default()
                    .bg(chrome)
                    .fg(Color::Black)
                    .add_modifier(Modifier::BOLD),
                pill_bg: Style::default().bg(pill).fg(Color::Black),
                pill_fg: Style::default()
                    .bg(pill)
                    .fg(sky)
                    .add_modifier(Modifier::BOLD),
                prefix_bg: Style::default().bg(amber).fg(Color::Black),
                prefix_fg: Style::default()
                    .bg(amber)
                    .fg(Color::Black)
                    .add_modifier(Modifier::BOLD),
                modal_bg: Style::default().bg(elevated).fg(Color::Black),
                backdrop: Style::default().fg(Color::Gray),
                active_row: Style::default().bg(Color::Rgb(219, 234, 254)),
                controlled: Style::default().fg(emerald).add_modifier(Modifier::BOLD),
                dialog: Style::default().fg(amber).add_modifier(Modifier::BOLD),
                busy: Style::default().fg(sky),
                stall: Style::default().fg(crimson).add_modifier(Modifier::BOLD),
                idle: Style::default().fg(emerald),
                dead: Style::default().fg(Color::DarkGray),
                border: Style::default().fg(slate),
                muted: Style::default().fg(Color::DarkGray),
                header: Style::default()
                    .fg(Color::Black)
                    .add_modifier(Modifier::BOLD),
            }
        }
        ThemeKind::HighContrast => Palette {
            // WCAG AAA: no Modifier::DIM anywhere, bright foregrounds on Black.
            observe_border: Style::default()
                .fg(Color::White)
                .add_modifier(Modifier::BOLD),
            control_border: Style::default()
                .fg(Color::LightGreen)
                .add_modifier(Modifier::BOLD),
            control_badge: Style::default()
                .fg(Color::Black)
                .bg(Color::LightGreen)
                .add_modifier(Modifier::BOLD),
            dialog_border: Style::default()
                .fg(Color::LightYellow)
                .add_modifier(Modifier::BOLD),
            dialog_urgent: Style::default()
                .fg(Color::Black)
                .bg(Color::LightYellow)
                .add_modifier(Modifier::BOLD),
            copy_border: Style::default()
                .fg(Color::LightCyan)
                .add_modifier(Modifier::BOLD),
            bar_bg: Style::default().bg(Color::Black).fg(Color::White),
            bar_fg: Style::default()
                .bg(Color::Black)
                .fg(Color::White)
                .add_modifier(Modifier::BOLD),
            pill_bg: Style::default()
                .bg(Color::White)
                .fg(Color::Black)
                .add_modifier(Modifier::BOLD),
            pill_fg: Style::default()
                .bg(Color::White)
                .fg(Color::Black)
                .add_modifier(Modifier::BOLD | Modifier::UNDERLINED),
            prefix_bg: Style::default().bg(Color::LightYellow).fg(Color::Black),
            prefix_fg: Style::default()
                .bg(Color::LightYellow)
                .fg(Color::Black)
                .add_modifier(Modifier::BOLD),
            modal_bg: Style::default().bg(Color::Black).fg(Color::White),
            backdrop: Style::default().fg(Color::White),
            active_row: Style::default()
                .fg(Color::Black)
                .bg(Color::LightCyan)
                .add_modifier(Modifier::BOLD),
            controlled: Style::default()
                .fg(Color::LightGreen)
                .add_modifier(Modifier::BOLD),
            dialog: Style::default()
                .fg(Color::LightYellow)
                .add_modifier(Modifier::BOLD),
            busy: Style::default()
                .fg(Color::LightCyan)
                .add_modifier(Modifier::BOLD),
            stall: Style::default()
                .fg(Color::LightRed)
                .add_modifier(Modifier::BOLD),
            idle: Style::default()
                .fg(Color::White)
                .add_modifier(Modifier::BOLD),
            dead: Style::default()
                .fg(Color::LightRed)
                .add_modifier(Modifier::BOLD),
            border: Style::default()
                .fg(Color::White)
                .add_modifier(Modifier::BOLD),
            muted: Style::default().fg(Color::White),
            header: Style::default()
                .fg(Color::White)
                .add_modifier(Modifier::BOLD),
        },
        ThemeKind::Ansi16 => Palette {
            observe_border: Style::default().fg(Color::Gray),
            control_border: Style::default()
                .fg(Color::Green)
                .add_modifier(Modifier::BOLD),
            control_badge: Style::default()
                .fg(Color::Black)
                .bg(Color::Green)
                .add_modifier(Modifier::BOLD),
            dialog_border: Style::default()
                .fg(Color::Yellow)
                .add_modifier(Modifier::BOLD),
            dialog_urgent: Style::default()
                .fg(Color::White)
                .bg(Color::Red)
                .add_modifier(Modifier::BOLD),
            copy_border: Style::default()
                .fg(Color::Cyan)
                .add_modifier(Modifier::BOLD),
            bar_bg: Style::default().bg(Color::Black).fg(Color::White),
            bar_fg: Style::default()
                .bg(Color::Black)
                .fg(Color::White)
                .add_modifier(Modifier::BOLD),
            pill_bg: Style::default().bg(Color::DarkGray).fg(Color::White),
            pill_fg: Style::default()
                .bg(Color::DarkGray)
                .fg(Color::Cyan)
                .add_modifier(Modifier::BOLD),
            prefix_bg: Style::default().bg(Color::Yellow).fg(Color::Black),
            prefix_fg: Style::default()
                .bg(Color::Yellow)
                .fg(Color::Black)
                .add_modifier(Modifier::BOLD),
            modal_bg: Style::default().bg(Color::Black).fg(Color::White),
            backdrop: Style::default().fg(Color::Gray),
            active_row: Style::default().bg(Color::Blue).fg(Color::White),
            controlled: Style::default().fg(Color::Green),
            dialog: Style::default()
                .fg(Color::Yellow)
                .add_modifier(Modifier::BOLD),
            busy: Style::default().fg(Color::Cyan),
            stall: Style::default().fg(Color::Red).add_modifier(Modifier::BOLD),
            idle: Style::default().fg(Color::Green),
            dead: Style::default().fg(Color::DarkGray),
            border: Style::default().fg(Color::Gray),
            muted: Style::default().fg(Color::Gray),
            header: Style::default().add_modifier(Modifier::BOLD),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_cycles_themes_and_groupings() {
        assert_eq!(
            ThemeKind::parse("high-contrast"),
            Ok(ThemeKind::HighContrast)
        );
        assert!(ThemeKind::parse("unknown").is_err());
        assert_eq!(ThemeKind::Dark.next().label(), "light");

        assert_eq!(GroupBy::parse("team"), Ok(GroupBy::Team));
        assert!(GroupBy::parse("bad").is_err());
        assert_eq!(GroupBy::Status.next().label(), "team");
        let _ = palette(ThemeKind::Ansi16);
    }

    #[test]
    fn high_contrast_has_zero_dim_and_no_color_strips_colors() {
        let hc = palette(ThemeKind::HighContrast);
        for st in [
            hc.observe_border,
            hc.control_border,
            hc.dialog_border,
            hc.copy_border,
            hc.muted,
            hc.backdrop,
            hc.dead,
        ] {
            assert!(!st.add_modifier.contains(Modifier::DIM), "{st:?}");
        }
        let plain = palette_with(ThemeKind::Dark, true);
        assert_eq!(plain.control_border.fg, None);
        assert_eq!(plain.bar_bg.bg, None);
        assert!(
            plain
                .control_badge
                .add_modifier
                .contains(Modifier::REVERSED)
        );

        let asc = border_set(false, true);
        assert_eq!(asc.top_left, "+");
        assert_eq!(Glyphs::for_ascii(true).star, "*");
        assert_eq!(Glyphs::for_ascii(false).star, "\u{2605}");
    }
}
