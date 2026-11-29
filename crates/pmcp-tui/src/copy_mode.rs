use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};

const MAX_OSC52_BYTES: usize = 64 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub enum CopyOutcome {
    Stay,
    Exit,
    Copy(String),
}

pub struct CopyMode {
    pub lines: Vec<String>,
    pub cursor_row: usize,
    pub cursor_col: usize,
    pub top: usize,
    pub anchor: Option<(usize, usize)>,
    pub search_input: Option<String>,
    pub search_backward: bool,
    pub query: String,
    pub matches: Vec<usize>,
    pub copied_chars: Option<usize>,
}

impl CopyMode {
    pub fn enter(mut lines: Vec<String>, view_height: usize) -> CopyMode {
        if lines.is_empty() {
            lines.push(String::new());
        }
        let body = view_height.saturating_sub(1).max(1);
        let last = lines.len().saturating_sub(1);
        let top = lines.len().saturating_sub(body);
        CopyMode {
            lines,
            cursor_row: last,
            cursor_col: 0,
            top,
            anchor: None,
            search_input: None,
            search_backward: false,
            query: String::new(),
            matches: Vec::new(),
            copied_chars: None,
        }
    }

    pub fn scroll_up(&mut self, n: usize, view_height: usize) {
        self.cursor_row = self.cursor_row.saturating_sub(n);
        self.ensure_visible(view_height);
    }

    pub fn scroll_down(&mut self, n: usize, view_height: usize) -> bool {
        let last = self.lines.len().saturating_sub(1);
        if self.cursor_row >= last && self.top + view_height.saturating_sub(1).max(1) >= self.lines.len() {
            return true;
        }
        self.cursor_row = (self.cursor_row + n).min(last);
        self.ensure_visible(view_height);
        false
    }

    pub fn click_row(&mut self, view_row: usize, col: usize) {
        let row = (self.top + view_row.saturating_sub(1)).min(self.lines.len().saturating_sub(1));
        self.cursor_row = row;
        self.cursor_col = col;
        self.anchor = Some((row, col));
    }

    pub fn drag_to(&mut self, view_row: usize, col: usize) {
        let row = (self.top + view_row.saturating_sub(1)).min(self.lines.len().saturating_sub(1));
        self.cursor_row = row;
        self.cursor_col = col;
    }

    pub fn finish_drag_copy(&mut self) -> Option<String> {
        let anchor = self.anchor?;
        if anchor == (self.cursor_row, self.cursor_col) {
            self.anchor = None;
            return None;
        }
        let text = self.selected_text();
        self.anchor = None;
        self.copied_chars = Some(text.chars().count());
        Some(text)
    }

    fn ensure_visible(&mut self, view_height: usize) {
        let body = view_height.saturating_sub(1).max(1);
        if self.cursor_row < self.top {
            self.top = self.cursor_row;
        } else if self.cursor_row >= self.top + body {
            self.top = self.cursor_row + 1 - body;
        }
    }

    fn recompute_matches(&mut self) {
        self.matches.clear();
        if self.query.is_empty() {
            return;
        }
        let needle = self.query.to_lowercase();
        for (idx, line) in self.lines.iter().enumerate() {
            if line.to_lowercase().contains(&needle) {
                self.matches.push(idx);
            }
        }
    }

    fn jump_match(&mut self, forward: bool, view_height: usize) {
        if self.matches.is_empty() {
            return;
        }
        let target = if forward {
            self.matches
                .iter()
                .copied()
                .find(|&r| r > self.cursor_row)
                .or_else(|| self.matches.first().copied())
        } else {
            self.matches
                .iter()
                .rev()
                .copied()
                .find(|&r| r < self.cursor_row)
                .or_else(|| self.matches.last().copied())
        };
        if let Some(row) = target {
            self.cursor_row = row;
            self.ensure_visible(view_height);
        }
    }

    fn selected_text(&self) -> String {
        let Some((ar, _)) = self.anchor else {
            return self
                .lines
                .get(self.cursor_row)
                .cloned()
                .unwrap_or_default();
        };
        let (start, end) = if ar <= self.cursor_row {
            (ar, self.cursor_row)
        } else {
            (self.cursor_row, ar)
        };
        let end = end.min(self.lines.len().saturating_sub(1));
        self.lines[start..=end].join("\n")
    }

    pub fn handle_key(&mut self, k: KeyEvent, view_height: usize) -> CopyOutcome {
        self.copied_chars = None;
        if let Some(buf) = self.search_input.as_mut() {
            match k.code {
                KeyCode::Esc => {
                    self.search_input = None;
                }
                KeyCode::Enter => {
                    self.query = buf.clone();
                    self.search_input = None;
                    self.recompute_matches();
                    self.jump_match(!self.search_backward, view_height);
                }
                KeyCode::Backspace => {
                    buf.pop();
                }
                KeyCode::Char(c) if !k.modifiers.contains(KeyModifiers::CONTROL) => {
                    buf.push(c);
                }
                _ => {}
            }
            return CopyOutcome::Stay;
        }

        let body = view_height.saturating_sub(1).max(1);
        let half = (body / 2).max(1);
        let last = self.lines.len().saturating_sub(1);
        match k.code {
            KeyCode::Esc | KeyCode::Char('q') => {
                if self.anchor.is_some() {
                    self.anchor = None;
                    return CopyOutcome::Stay;
                }
                return CopyOutcome::Exit;
            }
            KeyCode::Up | KeyCode::Char('k') => self.scroll_up(1, view_height),
            KeyCode::Down | KeyCode::Char('j') => {
                self.cursor_row = (self.cursor_row + 1).min(last);
                self.ensure_visible(view_height);
            }
            KeyCode::Left | KeyCode::Char('h') => {
                self.cursor_col = self.cursor_col.saturating_sub(1);
            }
            KeyCode::Right | KeyCode::Char('l') => {
                self.cursor_col = self.cursor_col.saturating_add(1);
            }
            KeyCode::PageUp | KeyCode::Char('b') => self.scroll_up(body, view_height),
            KeyCode::PageDown | KeyCode::Char('f') => {
                self.cursor_row = (self.cursor_row + body).min(last);
                self.ensure_visible(view_height);
            }
            KeyCode::Char('u') if k.modifiers.contains(KeyModifiers::CONTROL) => {
                self.scroll_up(half, view_height);
            }
            KeyCode::Char('d') if k.modifiers.contains(KeyModifiers::CONTROL) => {
                self.cursor_row = (self.cursor_row + half).min(last);
                self.ensure_visible(view_height);
            }
            KeyCode::Home | KeyCode::Char('g') => {
                self.cursor_row = 0;
                self.ensure_visible(view_height);
            }
            KeyCode::End | KeyCode::Char('G') => {
                self.cursor_row = last;
                self.ensure_visible(view_height);
            }
            KeyCode::Char('/') => {
                self.search_backward = false;
                self.search_input = Some(String::new());
            }
            KeyCode::Char('?') => {
                self.search_backward = true;
                self.search_input = Some(String::new());
            }
            KeyCode::Char('n') => self.jump_match(!self.search_backward, view_height),
            KeyCode::Char('N') => self.jump_match(self.search_backward, view_height),
            KeyCode::Char(' ') | KeyCode::Char('v') => {
                self.anchor = match self.anchor {
                    Some(_) => None,
                    None => Some((self.cursor_row, self.cursor_col)),
                };
            }
            KeyCode::Char('y') | KeyCode::Enter => {
                let text = self.selected_text();
                self.anchor = None;
                self.copied_chars = Some(text.chars().count());
                return CopyOutcome::Copy(text);
            }
            _ => {}
        }
        CopyOutcome::Stay
    }

    pub fn render_lines(&self, target_name: &str, view_height: usize) -> Vec<Line<'static>> {
        let body = view_height.saturating_sub(1).max(1);
        let total = self.lines.len();
        let scroll_from_bottom = total.saturating_sub(1).saturating_sub(self.cursor_row);
        let search_tag = if let Some(buf) = &self.search_input {
            let prefix = if self.search_backward { "?" } else { "/" };
            format!(" {prefix}{buf}_")
        } else if !self.query.is_empty() {
            let pos = self
                .matches
                .iter()
                .position(|&r| r == self.cursor_row)
                .map(|i| i + 1)
                .unwrap_or(0);
            format!(" [match {pos}/{}: \"{}\"]", self.matches.len(), self.query)
        } else if let Some(n) = self.copied_chars {
            format!(" [copied {n} chars via OSC 52]")
        } else if self.anchor.is_some() {
            " [VISUAL: y/Enter copy | Esc clear]".to_string()
        } else {
            " [j/k scroll | / search | v select | y copy | q exit]".to_string()
        };
        let header = format!(
            "[COPY MODE] {target_name} [{scroll_from_bottom}/{total}]{search_tag}"
        );
        let mut out = Vec::with_capacity(view_height);
        out.push(Line::from(Span::styled(
            header,
            Style::default()
                .fg(Color::Black)
                .bg(Color::Yellow)
                .add_modifier(Modifier::BOLD),
        )));
        let sel_range = self.anchor.map(|(ar, _)| {
            if ar <= self.cursor_row {
                (ar, self.cursor_row)
            } else {
                (self.cursor_row, ar)
            }
        });
        let end = (self.top + body).min(total);
        for idx in self.top..end {
            let text = &self.lines[idx];
            let is_selected = sel_range.is_some_and(|(a, b)| idx >= a && idx <= b);
            let is_cursor = idx == self.cursor_row;
            let is_match = !self.query.is_empty() && self.matches.binary_search(&idx).is_ok();
            let style = if is_selected {
                Style::default().fg(Color::Black).bg(Color::Cyan)
            } else if is_cursor {
                Style::default().add_modifier(Modifier::REVERSED)
            } else if is_match {
                Style::default().fg(Color::Yellow)
            } else {
                Style::default()
            };
            out.push(Line::from(Span::styled(text.clone(), style)));
        }
        out
    }
}

/// Formats an OSC 52 clipboard escape sequence (capped at 64 KiB for terminal safety).
pub fn osc52_sequence(text: &str) -> String {
    let bytes = text.as_bytes();
    let capped = if bytes.len() > MAX_OSC52_BYTES {
        &bytes[..MAX_OSC52_BYTES]
    } else {
        bytes
    };
    format!("\x1b]52;c;{}\x07", base64_encode(capped))
}

pub fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn k(code: KeyCode) -> KeyEvent {
        KeyEvent::new(code, KeyModifiers::NONE)
    }

    #[test]
    fn base64_and_osc52_encode_correctly() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(osc52_sequence("hello"), "\x1b]52;c;aGVsbG8=\x07");
    }

    #[test]
    fn copy_mode_scrolls_searches_selects_and_copies() {
        let lines: Vec<String> = (0..20).map(|i| format!("line {i} token")).collect();
        let mut cm = CopyMode::enter(lines, 10);
        assert_eq!(cm.cursor_row, 19);
        assert_eq!(cm.handle_key(k(KeyCode::Char('g')), 10), CopyOutcome::Stay);
        assert_eq!(cm.cursor_row, 0);
        // Search for "12"
        cm.handle_key(k(KeyCode::Char('/')), 10);
        cm.handle_key(k(KeyCode::Char('1')), 10);
        cm.handle_key(k(KeyCode::Char('2')), 10);
        cm.handle_key(k(KeyCode::Enter), 10);
        assert_eq!(cm.cursor_row, 12);
        // Visual select lines 12..=13 and copy
        cm.handle_key(k(KeyCode::Char('v')), 10);
        cm.handle_key(k(KeyCode::Char('j')), 10);
        assert_eq!(
            cm.handle_key(k(KeyCode::Char('y')), 10),
            CopyOutcome::Copy("line 12 token\nline 13 token".into())
        );
        assert_eq!(cm.handle_key(k(KeyCode::Char('q')), 10), CopyOutcome::Exit);
    }
}
