use crossterm::event::{KeyCode, KeyEvent, KeyEventKind, KeyModifiers};

// 3-Layer Hybrid Keymap:
// Layer 1 (default preset, unlocked): Alt+0..9, Alt+Arrows, Alt+Shift+Arrows, Alt+a, F1.
// Layer 2 (always active): Ctrl-<prefix> (default Ctrl-g) followed by one lowercase/punctuation key.
// Layer 3 (--keymap default|tmux): tmux disables Layer 1 Alt+ interception and adds % / " splits.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum KeymapPreset {
    #[default]
    Default,
    Tmux,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ResizeDir {
    Left,
    Right,
    Up,
    Down,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    Main,
    // A worker by its dock number, or the next one.
    Observe(Option<usize>),
    WorkerMenu,
    Control,
    Release,
    History,
    Mailbox,
    Management,
    ApprovalQueue,
    JumpDialog,
    Palette,
    SpawnModal,
    SwapModal,
    LifecycleMenu,
    SplitVertical,
    SplitHorizontal,
    ToggleZoom,
    ToggleWall,
    FocusNextPane,
    DockStep(isize),
    LastWorker,
    ToggleActiveOnly,
    FitWidth,
    CopyMode,
    ToggleMouse,
    GitDiff,
    SystemMonitor,
    ToggleIdleBucket,
    CycleGroupBy,
    CycleTheme,
    Resize(ResizeDir),
    ToggleLock,
    Detach,
    Dismiss,
    Help,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Action(Action),
    // A key for the session; it reaches the PTY only while this view holds control.
    Forward(KeyEvent),
    // The prefix itself, or a key after it that means nothing.
    Nothing,
}

pub struct Keys {
    pub preset: KeymapPreset,
    pub locked: bool,
    pub prefix: char,
    pending: bool,
}

impl Default for Keys {
    fn default() -> Self {
        Self {
            preset: KeymapPreset::Default,
            locked: false,
            prefix: 'g',
            pending: false,
        }
    }
}

impl Keys {
    pub fn with_config(preset: KeymapPreset, prefix: char) -> Self {
        Self {
            preset,
            locked: false,
            prefix: prefix.to_ascii_lowercase(),
            pending: false,
        }
    }

    pub fn is_armed(&self) -> bool {
        self.pending
    }

    fn is_prefix(&self, k: &KeyEvent) -> bool {
        k.code == KeyCode::Char(self.prefix) && k.modifiers.contains(KeyModifiers::CONTROL)
    }

    fn layer1(&self, k: &KeyEvent) -> Option<Action> {
        if self.preset != KeymapPreset::Default || self.locked {
            return None;
        }
        if k.code == KeyCode::F(1) && k.modifiers.is_empty() {
            return Some(Action::Palette);
        }
        if k.code == KeyCode::F(2) && k.modifiers.is_empty() {
            return Some(Action::SystemMonitor);
        }
        if !k.modifiers.contains(KeyModifiers::ALT) || k.modifiers.contains(KeyModifiers::CONTROL) {
            return None;
        }
        let shift = k.modifiers.contains(KeyModifiers::SHIFT);
        match k.code {
            KeyCode::Char('0') | KeyCode::Home if !shift => Some(Action::Main),
            KeyCode::Char(c @ '1'..='9') if !shift => {
                Some(Action::Observe(Some(c as usize - '0' as usize)))
            }
            KeyCode::Char('a') if !shift => Some(Action::ApprovalQueue),
            KeyCode::Char('p') if !shift => Some(Action::Palette),
            KeyCode::Char(';') if !shift => Some(Action::LastWorker),
            KeyCode::Left if shift => Some(Action::Resize(ResizeDir::Left)),
            KeyCode::Right if shift => Some(Action::Resize(ResizeDir::Right)),
            KeyCode::Up if shift => Some(Action::Resize(ResizeDir::Up)),
            KeyCode::Down if shift => Some(Action::Resize(ResizeDir::Down)),
            KeyCode::Up if !shift => Some(Action::DockStep(-1)),
            KeyCode::Down if !shift => Some(Action::DockStep(1)),
            KeyCode::PageUp if !shift => Some(Action::DockStep(-10)),
            KeyCode::PageDown if !shift => Some(Action::DockStep(10)),
            KeyCode::Left | KeyCode::Right if !shift => Some(Action::FocusNextPane),
            _ => None,
        }
    }

    pub fn feed(&mut self, k: KeyEvent) -> Outcome {
        if k.kind == KeyEventKind::Release {
            return Outcome::Nothing;
        }
        if !self.pending {
            if self.is_prefix(&k) {
                self.pending = true;
                return Outcome::Nothing;
            }
            if let Some(action) = self.layer1(&k) {
                return Outcome::Action(action);
            }
            return Outcome::Forward(k);
        }
        self.pending = false;
        if self.is_prefix(&k) {
            return Outcome::Forward(k);
        }
        let action = match k.code {
            KeyCode::Tab => Action::FocusNextPane,
            KeyCode::Left => Action::Resize(ResizeDir::Left),
            KeyCode::Right => Action::Resize(ResizeDir::Right),
            KeyCode::Up => Action::Resize(ResizeDir::Up),
            KeyCode::Down => Action::Resize(ResizeDir::Down),
            KeyCode::Char(c) => match c {
                'm' => Action::Main,
                'w' => Action::Observe(None),
                '1'..='9' => Action::Observe(Some(c as usize - '0' as usize)),
                'n' => Action::WorkerMenu,
                'p' => Action::Palette,
                's' | 'S' => Action::SwapModal,
                'x' | 'X' => Action::LifecycleMenu,
                'c' | 'C' | 'ㅊ' => Action::Control,
                'r' | 'ㄱ' => Action::Release,
                'R' => Action::FitWidth,
                '[' => Action::CopyMode,
                'M' | 't' => Action::ToggleMouse,
                'h' => Action::History,
                'b' => Action::Mailbox,
                'g' => Action::Management,
                'D' => Action::GitDiff,
                'i' => Action::SystemMonitor,
                'I' => Action::ToggleIdleBucket,
                'G' => Action::CycleGroupBy,
                'T' => Action::CycleTheme,
                'a' => Action::ApprovalQueue,
                'j' => Action::JumpDialog,
                'v' => Action::SplitVertical,
                '-' => Action::SplitHorizontal,
                '%' if self.preset == KeymapPreset::Tmux => Action::SplitVertical,
                '"' if self.preset == KeymapPreset::Tmux => Action::SplitHorizontal,
                'z' => Action::ToggleZoom,
                'f' => Action::ToggleWall,
                'o' => Action::FocusNextPane,
                ';' => Action::LastWorker,
                'u' => Action::ToggleActiveOnly,
                'H' => Action::Resize(ResizeDir::Left),
                'L' => Action::Resize(ResizeDir::Right),
                'K' => Action::Resize(ResizeDir::Up),
                'J' => Action::Resize(ResizeDir::Down),
                'l' => Action::ToggleLock,
                'd' | 'q' => Action::Detach,
                '!' => Action::Dismiss,
                '?' => Action::Help,
                _ => return Outcome::Nothing,
            },
            _ => return Outcome::Nothing,
        };
        Outcome::Action(action)
    }
}

pub const HELP: &str = "m/Alt+0 main; w/1-9/Alt+1-9 worker; a/Alt+a approvals; j dialog; \
c control; r release; v/- split; z zoom; f wall; o focus; l lock; h history; b mailbox; \
g management; d detach; ! dismiss; double Ctrl-g forwards native Ctrl-g";

pub const HELP_LINES: &[&str] = &[
    "KEYMAP & ACCESSIBILITY HELP (Esc, q, ? or Ctrl-g ? closes)",
    "",
    "NAVIGATION (0..N):",
    "  Alt+Up / Alt+Down   Browse all Fleet sessions 0..N (slot 0 MAIN + workers)",
    "  Alt+0  / Alt+Home   Jump straight to slot 0 (MAIN) | Ctrl-g m",
    "  Alt+;  / Ctrl-g ;   Toggle previous desk and restore scroll offset",
    "  Alt+1..9 / Ctrl-g w Observe worker 1..9 or cycle next worker",
    "  Space  / Ctrl-g I   Fold or unfold the IDLE Fleet bucket",
    "",
    "CONTROL & SAFETY:",
    "  Ctrl-g c            Take writable control (OBSERVE -> CONTROL ON)",
    "  Ctrl-g r            Release control lease (back to OBSERVE / INPUT OFF)",
    "  Rule                Sessions start OBSERVE / INPUT OFF; zero auto-replay",
    "",
    "MODALS & LAYOUT:",
    "  Alt+a / Ctrl-g a    Approval Queue (Enter focuses high-risk in native pane)",
    "  F1 / Ctrl-g p       Command Palette | Ctrl-g j jump to next [DIALOG]",
    "  F2 / Ctrl-g i       System & Fleet Monitor (s cycle sort | Enter focus)",
    "  Ctrl-g v / - / z / f Dual Vertical / Horizontal / Zoom / 2x2 Wall",
    "  Ctrl-g [ / D / b / h Copy Mode / Git Diff / Mailbox / History",
    "  Ctrl-g s / n / x    Swap Provider / Spawn Worker / Lifecycle Menu",
    "",
    "MOUSE & CLIPBOARD:",
    "  Single click        Observe Fleet row 0..N, click bottom pills or [!] badge",
    "  Double click        Focus row and acquire CONTROL ON lease",
    "  Drag divider / pane Resize sidebar divider; drag inner pane for OSC 52 copy",
    "",
    "ACCESSIBILITY:",
    "  Ctrl-g T            Cycle theme: dark -> light -> high-contrast -> ansi16",
    "  CLI / Env           --ascii-borders | --reduce-motion | NO_COLOR=1",
    "  Ctrl-g l / d / !    Lock Alt+ shortcuts | Detach cleanly | Dismiss error",
];

#[cfg(test)]
mod tests {
    use super::*;

    fn key(c: char, m: KeyModifiers) -> KeyEvent {
        KeyEvent::new(KeyCode::Char(c), m)
    }

    #[test]
    fn the_prefix_picks_one_action_and_twice_forwards_itself() {
        let mut k = Keys::default();
        assert!(!k.is_armed());
        let plain = key('x', KeyModifiers::NONE);
        assert_eq!(k.feed(plain), Outcome::Forward(plain));
        let prefix = key('g', KeyModifiers::CONTROL);
        assert_eq!(k.feed(prefix), Outcome::Nothing);
        assert!(k.is_armed());
        assert_eq!(
            k.feed(key('2', KeyModifiers::NONE)),
            Outcome::Action(Action::Observe(Some(2)))
        );
        assert!(!k.is_armed());
        // The prefix lasts for one key only.
        assert_eq!(
            k.feed(key('c', KeyModifiers::NONE)),
            Outcome::Forward(key('c', KeyModifiers::NONE))
        );
        k.feed(prefix);
        assert_eq!(k.feed(prefix), Outcome::Forward(prefix));
        k.feed(prefix);
        assert_eq!(
            k.feed(key('x', KeyModifiers::NONE)),
            Outcome::Action(Action::LifecycleMenu)
        );
        k.feed(prefix);
        assert_eq!(k.feed(key('Z', KeyModifiers::NONE)), Outcome::Nothing);
        k.feed(prefix);
        assert_eq!(
            k.feed(key('q', KeyModifiers::NONE)),
            Outcome::Action(Action::Detach)
        );
        k.feed(prefix);
        assert_eq!(
            k.feed(key('d', KeyModifiers::NONE)),
            Outcome::Action(Action::Detach)
        );
    }

    #[test]
    fn layer1_direct_shortcuts_respect_lock_and_tmux_preset() {
        let mut k = Keys::default();
        assert_eq!(
            k.feed(key('0', KeyModifiers::ALT)),
            Outcome::Action(Action::Main)
        );
        assert_eq!(
            k.feed(KeyEvent::new(KeyCode::Home, KeyModifiers::ALT)),
            Outcome::Action(Action::Main)
        );
        assert_eq!(
            k.feed(key(';', KeyModifiers::ALT)),
            Outcome::Action(Action::LastWorker)
        );
        assert_eq!(
            k.feed(key('3', KeyModifiers::ALT)),
            Outcome::Action(Action::Observe(Some(3)))
        );
        assert_eq!(
            k.feed(key('a', KeyModifiers::ALT)),
            Outcome::Action(Action::ApprovalQueue)
        );
        assert_eq!(
            k.feed(KeyEvent::new(KeyCode::F(1), KeyModifiers::NONE)),
            Outcome::Action(Action::Palette)
        );
        assert_eq!(
            k.feed(KeyEvent::new(KeyCode::F(2), KeyModifiers::NONE)),
            Outcome::Action(Action::SystemMonitor)
        );
        // Lock passes Alt+ keys verbatim.
        k.locked = true;
        let alt_a = key('a', KeyModifiers::ALT);
        assert_eq!(k.feed(alt_a), Outcome::Forward(alt_a));
        // Prefix still works while locked so the operator can unlock.
        let prefix = key('g', KeyModifiers::CONTROL);
        assert_eq!(k.feed(prefix), Outcome::Nothing);
        assert_eq!(
            k.feed(key('l', KeyModifiers::NONE)),
            Outcome::Action(Action::ToggleLock)
        );

        // Tmux preset disables Layer 1 Alt+ and enables % / " splits.
        let mut tm = Keys::with_config(KeymapPreset::Tmux, 'g');
        assert_eq!(tm.feed(alt_a), Outcome::Forward(alt_a));
        tm.feed(prefix);
        assert_eq!(
            tm.feed(key('%', KeyModifiers::NONE)),
            Outcome::Action(Action::SplitVertical)
        );
        tm.feed(prefix);
        assert_eq!(
            tm.feed(key('"', KeyModifiers::NONE)),
            Outcome::Action(Action::SplitHorizontal)
        );
    }
}
