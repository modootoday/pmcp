use ratatui::style::{Color, Modifier, Style};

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

pub fn palette(kind: ThemeKind) -> Palette {
    match kind {
        ThemeKind::Dark => Palette {
            controlled: Style::default().fg(Color::Green),
            dialog: Style::default().fg(Color::Yellow).add_modifier(Modifier::BOLD),
            busy: Style::default().fg(Color::Cyan),
            stall: Style::default().fg(Color::Magenta).add_modifier(Modifier::BOLD),
            idle: Style::default().fg(Color::Green),
            dead: Style::default().fg(Color::Red).add_modifier(Modifier::DIM),
            border: Style::default().fg(Color::DarkGray),
            muted: Style::default().fg(Color::DarkGray),
            header: Style::default().add_modifier(Modifier::BOLD),
        },
        ThemeKind::Light => Palette {
            controlled: Style::default().fg(Color::Green),
            dialog: Style::default().fg(Color::Magenta).add_modifier(Modifier::BOLD),
            busy: Style::default().fg(Color::Blue),
            stall: Style::default().fg(Color::Red).add_modifier(Modifier::BOLD),
            idle: Style::default().fg(Color::Green),
            dead: Style::default().fg(Color::Gray),
            border: Style::default().fg(Color::Gray),
            muted: Style::default().fg(Color::DarkGray),
            header: Style::default().add_modifier(Modifier::BOLD),
        },
        ThemeKind::HighContrast => Palette {
            controlled: Style::default().fg(Color::LightGreen).add_modifier(Modifier::BOLD),
            dialog: Style::default().fg(Color::LightYellow).add_modifier(Modifier::BOLD),
            busy: Style::default().fg(Color::LightCyan).add_modifier(Modifier::BOLD),
            stall: Style::default().fg(Color::LightRed).add_modifier(Modifier::BOLD),
            idle: Style::default().fg(Color::White),
            dead: Style::default().fg(Color::Red),
            border: Style::default().fg(Color::White),
            muted: Style::default().fg(Color::Gray),
            header: Style::default().fg(Color::White).add_modifier(Modifier::BOLD),
        },
        ThemeKind::Ansi16 => Palette {
            controlled: Style::default().fg(Color::Green),
            dialog: Style::default().fg(Color::Yellow),
            busy: Style::default().fg(Color::Cyan),
            stall: Style::default().fg(Color::Red),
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
        assert_eq!(ThemeKind::parse("high-contrast"), Ok(ThemeKind::HighContrast));
        assert!(ThemeKind::parse("unknown").is_err());
        assert_eq!(ThemeKind::Dark.next().label(), "light");

        assert_eq!(GroupBy::parse("team"), Ok(GroupBy::Team));
        assert!(GroupBy::parse("bad").is_err());
        assert_eq!(GroupBy::Status.next().label(), "team");
        let _ = palette(ThemeKind::Ansi16);
    }
}
