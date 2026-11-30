use crate::events::{Effect, Panel};
use crate::state::App;
use crate::summary::safe;
use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};

// History is the session's own transcript from pmcp-pty, bounded like the tmux view (2000 lines,
// 64 KiB); the mailbox panel shows metadata only. Neither ever types into a session.
pub const HISTORY_LINES: usize = 2000;
pub const HISTORY_BYTES: usize = 64 * 1024;

impl App {
    pub(crate) fn show_history(&mut self, id: String, text: &str) -> Vec<Effect> {
        // The last 64 KiB, starting at a whole line.
        let mut start = text.len().saturating_sub(HISTORY_BYTES);
        while !text.is_char_boundary(start) {
            start += 1;
        }
        if start > 0 {
            start = text[start..]
                .find('\n')
                .map_or(text.len(), |i| start + i + 1);
        }
        let mut lines: Vec<String> = text[start..].lines().map(safe).collect();
        if lines.len() > HISTORY_LINES {
            lines.drain(..lines.len() - HISTORY_LINES);
        }
        lines.insert(0, format!("OWNED HISTORY {} (Esc or q returns)", safe(&id)));
        self.history_top = lines.len().saturating_sub(self.page());
        self.history = lines;
        self.panel = Panel::History;
        Vec::new()
    }

    pub(crate) fn show_mailbox(&mut self, rows: Option<Vec<String>>) -> Vec<Effect> {
        self.mailbox_selected = 0;
        self.mailbox_reply = None;
        self.mailbox = match rows {
            None => vec!["MAILBOX / not configured".into()],
            Some(rows) => {
                let mut lines = vec!["MAILBOX / metadata only".to_string()];
                lines.extend(rows);
                lines.extend(
                    [
                        "",
                        "Up/Down select | a ACK | r reply (--wake, never types into PTY) | R refresh",
                        "ACK is not completion. Message bodies never authorize input.",
                        "Esc, q or Ctrl-g m returns.",
                    ]
                    .map(String::from),
                );
                lines
            }
        };
        self.panel = Panel::Mailbox;
        Vec::new()
    }

    fn mailbox_rows(&self) -> &[String] {
        if self.mailbox.len() <= 5 {
            return &[];
        }
        &self.mailbox[1..self.mailbox.len().saturating_sub(4)]
    }

    fn selected_mail_id(&self) -> Option<String> {
        let row = self.mailbox_rows().get(self.mailbox_selected)?;
        row.split_whitespace().next().map(String::from)
    }

    pub fn mailbox_display(&self) -> Vec<String> {
        let rows = self.mailbox_rows();
        if rows.is_empty() {
            return self.mailbox.clone();
        }
        let mut out = Vec::with_capacity(self.mailbox.len() + 1);
        out.push(self.mailbox[0].clone());
        let sel = self.mailbox_selected.min(rows.len().saturating_sub(1));
        for (i, row) in rows.iter().enumerate() {
            let mark = if i == sel { "> " } else { "  " };
            out.push(format!("{mark}{row}"));
        }
        if let Some(reply) = &self.mailbox_reply {
            out.push(format!("Reply> {reply}_  (Enter send | Esc cancel)"));
        }
        out.extend(self.mailbox[1 + rows.len()..].iter().cloned());
        out
    }

    fn page(&self) -> usize {
        let compact = crate::layout::plan_with(self.cols, self.rows, self.layout)
            .is_ok_and(|p| p.tab_strip.is_some());
        crate::layout::large_modal_inner(self.cols, self.rows, compact)
            .height
            .max(1) as usize
    }

    pub(crate) fn panel_key(&mut self, k: KeyEvent) -> Vec<Effect> {
        if self.panel == Panel::Mailbox {
            return self.mailbox_key(k);
        }
        let page = self.page();
        let last = self.history.len().saturating_sub(page);
        let top = self.history_top;
        match k.code {
            KeyCode::Esc | KeyCode::Char('q') => self.panel = Panel::Native,
            KeyCode::Up => self.history_top = top.saturating_sub(1),
            KeyCode::Down => self.history_top = (top + 1).min(last),
            KeyCode::PageUp => self.history_top = top.saturating_sub(page),
            KeyCode::PageDown => self.history_top = (top + page).min(last),
            KeyCode::Home => self.history_top = 0,
            KeyCode::End => self.history_top = last,
            _ => {}
        }
        Vec::new()
    }

    fn mailbox_key(&mut self, k: KeyEvent) -> Vec<Effect> {
        if let Some(buf) = self.mailbox_reply.as_mut() {
            match k.code {
                KeyCode::Esc => {
                    self.mailbox_reply = None;
                }
                KeyCode::Backspace => {
                    buf.pop();
                }
                KeyCode::Enter => {
                    let text = buf.trim().to_string();
                    self.mailbox_reply = None;
                    if !text.is_empty()
                        && let Some(id) = self.selected_mail_id()
                    {
                        return vec![Effect::ReplyMail { id, text }];
                    }
                }
                KeyCode::Char(c) if !k.modifiers.contains(KeyModifiers::CONTROL) => {
                    buf.push(c);
                }
                _ => {}
            }
            return Vec::new();
        }
        let count = self.mailbox_rows().len();
        match k.code {
            KeyCode::Esc | KeyCode::Char('q') => self.panel = Panel::Native,
            KeyCode::Up | KeyCode::Char('k') => {
                self.mailbox_selected = self.mailbox_selected.saturating_sub(1);
            }
            KeyCode::Down | KeyCode::Char('j') if count > 0 => {
                self.mailbox_selected = (self.mailbox_selected + 1).min(count - 1);
            }
            KeyCode::Char('a') => {
                if let Some(id) = self.selected_mail_id() {
                    return vec![Effect::AckMail { id }];
                }
            }
            KeyCode::Char('r') if self.selected_mail_id().is_some() => {
                self.mailbox_reply = Some(String::new());
            }
            KeyCode::Char('R') => return vec![Effect::ReadMailbox],
            _ => {}
        }
        Vec::new()
    }
}
