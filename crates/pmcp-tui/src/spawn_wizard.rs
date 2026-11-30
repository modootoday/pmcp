use crate::provision::{
    Isolation, LaunchPlan, MEMORY_CHOICES_MB, ROLES, RUNTIMES, SpawnSpec, plan, preview,
};
use crate::summary::safe;
use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use serde::Deserialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

// The spawn form: a preset fills it, the person changes what differs, Enter launches one desk.
// A new desk is always attached read-only; nothing is typed into it.

/// One [tui.presets.<name>] table as the launcher hands it over.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct Preset {
    pub name: String,
    pub runtime: Option<String>,
    pub isolation: Option<String>,
    pub model: Option<String>,
    pub role: Option<String>,
    pub group: Option<String>,
    pub memory_mb: Option<u32>,
}

pub fn read_presets(path: &Path) -> Result<Vec<Preset>, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let presets: Vec<Preset> =
        serde_json::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(presets.into_iter().filter(|p| !p.name.is_empty()).collect())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Field {
    Preset,
    Name,
    Isolation,
    Path,
    Runtime,
    Model,
    Role,
    Group,
    Memory,
    Task,
    Show,
}

const FIELDS: &[Field] = &[
    Field::Preset,
    Field::Name,
    Field::Isolation,
    Field::Path,
    Field::Runtime,
    Field::Model,
    Field::Role,
    Field::Group,
    Field::Memory,
    Field::Task,
    Field::Show,
];

const ISOLATIONS: &[&str] = &["worktree", "existing", "scratch"];
const TEXT_MAX: usize = 400;

#[derive(Debug, PartialEq, Eq)]
pub enum WizardOutcome {
    Stay,
    Close,
    Submit { plan: LaunchPlan, show: bool },
}

pub struct SpawnWizard {
    presets: Vec<Preset>,
    project_root: PathBuf,
    shell: String,
    host_labels: BTreeMap<String, String>,
    preset_idx: Option<usize>,
    field: usize,
    name: String,
    isolation_idx: usize,
    path: String,
    runtime_idx: usize,
    model: String,
    role_idx: usize,
    group: String,
    memory_idx: usize,
    task: String,
    show: bool,
    pub hint: Option<String>,
}

fn position(list: &[&str], value: Option<&str>) -> Option<usize> {
    value.and_then(|v| list.iter().position(|item| *item == v))
}

fn step(index: usize, len: usize, forward: bool) -> usize {
    match forward {
        true => (index + 1) % len,
        false => (index + len - 1) % len,
    }
}

impl SpawnWizard {
    pub fn open(
        presets: Vec<Preset>,
        project_root: PathBuf,
        shell: String,
        host_labels: BTreeMap<String, String>,
    ) -> SpawnWizard {
        let mut wizard = SpawnWizard {
            presets,
            project_root,
            shell,
            host_labels,
            preset_idx: None,
            field: 1,
            name: String::new(),
            isolation_idx: 0,
            path: String::new(),
            runtime_idx: 0,
            model: String::new(),
            role_idx: 0,
            group: String::new(),
            memory_idx: 0,
            task: String::new(),
            show: false,
            hint: None,
        };
        if !wizard.presets.is_empty() {
            wizard.apply_preset(0);
        }
        wizard
    }

    // A preset sets only what it names; the name, path and task stay as typed.
    fn apply_preset(&mut self, index: usize) {
        let Some(preset) = self.presets.get(index).cloned() else {
            return;
        };
        self.preset_idx = Some(index);
        if let Some(i) = position(RUNTIMES, preset.runtime.as_deref()) {
            self.runtime_idx = i;
        }
        if let Some(i) = position(ISOLATIONS, preset.isolation.as_deref()) {
            self.isolation_idx = i;
        }
        if let Some(i) = position(ROLES, preset.role.as_deref()) {
            self.role_idx = i;
        }
        self.model = preset.model.unwrap_or_default();
        self.group = preset.group.unwrap_or_default();
        self.memory_idx = preset
            .memory_mb
            .and_then(|mb| MEMORY_CHOICES_MB.iter().position(|c| *c == mb))
            .unwrap_or(0);
    }

    fn current(&self) -> Field {
        FIELDS[self.field]
    }

    fn skipped(&self, field: Field) -> bool {
        match field {
            Field::Preset => self.presets.is_empty(),
            Field::Path => ISOLATIONS[self.isolation_idx] != "existing",
            _ => false,
        }
    }

    fn move_field(&mut self, forward: bool) {
        loop {
            self.field = step(self.field, FIELDS.len(), forward);
            if !self.skipped(self.current()) {
                return;
            }
        }
    }

    fn text_mut(&mut self) -> Option<&mut String> {
        match self.current() {
            Field::Name => Some(&mut self.name),
            Field::Path => Some(&mut self.path),
            Field::Model => Some(&mut self.model),
            Field::Group => Some(&mut self.group),
            Field::Task => Some(&mut self.task),
            _ => None,
        }
    }

    fn cycle(&mut self, forward: bool) {
        match self.current() {
            Field::Preset => {
                let next = step(self.preset_idx.unwrap_or(0), self.presets.len(), forward);
                self.apply_preset(next);
            }
            Field::Isolation => {
                self.isolation_idx = step(self.isolation_idx, ISOLATIONS.len(), forward)
            }
            Field::Runtime => self.runtime_idx = step(self.runtime_idx, RUNTIMES.len(), forward),
            Field::Role => self.role_idx = step(self.role_idx, ROLES.len(), forward),
            Field::Memory => {
                self.memory_idx = step(self.memory_idx, MEMORY_CHOICES_MB.len(), forward)
            }
            Field::Show => self.show = !self.show,
            _ => {}
        }
    }

    pub fn spec(&self) -> SpawnSpec {
        let filled = |text: &str| (!text.trim().is_empty()).then(|| text.trim().to_string());
        let isolation = match ISOLATIONS[self.isolation_idx] {
            "existing" => Isolation::Existing(self.path.clone()),
            "scratch" => Isolation::Scratch,
            _ => Isolation::Worktree,
        };
        SpawnSpec {
            name: self.name.trim().to_string(),
            runtime: RUNTIMES[self.runtime_idx].to_string(),
            isolation,
            model: filled(&self.model),
            role: ROLES[self.role_idx].to_string(),
            group: filled(&self.group),
            memory_mb: MEMORY_CHOICES_MB[self.memory_idx],
            init_task: filled(&self.task),
            preset: self.preset_idx.map(|i| self.presets[i].name.clone()),
        }
    }

    fn planned(&self) -> Result<LaunchPlan, String> {
        plan(
            &self.spec(),
            &self.project_root,
            &self.shell,
            &self.host_labels,
        )
    }

    pub fn handle_key(&mut self, k: KeyEvent) -> WizardOutcome {
        self.hint = None;
        match k.code {
            KeyCode::Esc => return WizardOutcome::Close,
            KeyCode::Tab | KeyCode::Down => self.move_field(true),
            KeyCode::BackTab | KeyCode::Up => self.move_field(false),
            KeyCode::Enter => match self.planned() {
                Ok(plan) => {
                    return WizardOutcome::Submit {
                        plan,
                        show: self.show,
                    };
                }
                Err(why) => self.hint = Some(why),
            },
            KeyCode::Left => self.cycle(false),
            KeyCode::Right => self.cycle(true),
            KeyCode::Backspace => {
                if let Some(text) = self.text_mut() {
                    text.pop();
                }
            }
            KeyCode::Char(' ') if self.text_mut().is_none() => self.cycle(true),
            KeyCode::Char(c) if !k.modifiers.contains(KeyModifiers::CONTROL) => {
                if let Some(text) = self.text_mut().filter(|t| t.len() < TEXT_MAX) {
                    text.push(c);
                }
            }
            _ => {}
        }
        WizardOutcome::Stay
    }

    /// Pasted text goes into the text field under the cursor, as one line.
    pub fn paste(&mut self, pasted: &str) {
        let line: String = pasted
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .collect();
        if let Some(text) = self.text_mut() {
            let room = TEXT_MAX.saturating_sub(text.len());
            text.extend(line.trim().chars().take(room));
        }
    }

    fn row(&self, field: Field, label: &str, value: String) -> Line<'static> {
        let here = self.current() == field;
        let mark = if here { ">" } else { " " };
        let style = match here {
            true => Style::default()
                .fg(Color::Cyan)
                .add_modifier(Modifier::BOLD),
            false => Style::default(),
        };
        Line::from(Span::styled(format!("{mark} {label:<10}: {value}"), style))
    }

    fn typed(&self, field: Field, text: &str, empty: &str) -> String {
        let here = self.current() == field;
        match (text.is_empty(), here) {
            (true, false) => empty.to_string(),
            (_, true) => format!("{}_", safe(text)),
            (false, false) => safe(text),
        }
    }

    pub fn render_lines(&self) -> Vec<Line<'static>> {
        let choice = |value: &str| format!("< {value} >");
        let memory = match MEMORY_CHOICES_MB[self.memory_idx] {
            0 => "no cap".to_string(),
            mb => format!("{mb} MiB"),
        };
        let mut lines = vec![Line::from(Span::styled(
            "SPAWN DESK  Tab/Up/Down field | Left/Right choose | Enter spawn | Esc cancel",
            Style::default()
                .fg(Color::Black)
                .bg(Color::Green)
                .add_modifier(Modifier::BOLD),
        ))];
        if let Some(i) = self.preset_idx {
            lines.push(self.row(
                Field::Preset,
                "Preset",
                choice(&safe(&self.presets[i].name)),
            ));
        }
        lines.push(self.row(
            Field::Name,
            "Desk name",
            self.typed(Field::Name, &self.name, "(required)"),
        ));
        lines.push(self.row(
            Field::Isolation,
            "Isolation",
            choice(ISOLATIONS[self.isolation_idx]),
        ));
        if !self.skipped(Field::Path) {
            lines.push(self.row(
                Field::Path,
                "Path",
                self.typed(Field::Path, &self.path, "(project root)"),
            ));
        }
        lines.push(self.row(
            Field::Runtime,
            "Runtime",
            choice(RUNTIMES[self.runtime_idx]),
        ));
        lines.push(self.row(
            Field::Model,
            "Model",
            self.typed(Field::Model, &self.model, "(runtime default)"),
        ));
        lines.push(self.row(Field::Role, "Role", choice(ROLES[self.role_idx])));
        lines.push(self.row(
            Field::Group,
            "Group",
            self.typed(Field::Group, &self.group, "(none)"),
        ));
        lines.push(self.row(Field::Memory, "Memory", choice(&memory)));
        lines.push(self.row(
            Field::Task,
            "Init task",
            self.typed(Field::Task, &self.task, "(none)"),
        ));
        let after = if self.show {
            "show it (read-only)"
        } else {
            "stay here"
        };
        lines.push(self.row(Field::Show, "After", choice(after)));
        let (text, color) = match (&self.hint, self.planned()) {
            (Some(hint), _) => (hint.clone(), Color::Red),
            (None, Ok(plan)) => (format!("Preview: {}", preview(&plan)), Color::DarkGray),
            (None, Err(why)) => (why, Color::DarkGray),
        };
        lines.push(Line::from(Span::styled(
            safe(&text),
            Style::default().fg(color),
        )));
        lines
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::provision::Workdir;

    fn key(code: KeyCode) -> KeyEvent {
        KeyEvent::new(code, KeyModifiers::NONE)
    }

    fn wizard(presets: Vec<Preset>) -> SpawnWizard {
        SpawnWizard::open(
            presets,
            PathBuf::from("/repo"),
            "/bin/sh".into(),
            BTreeMap::new(),
        )
    }

    fn type_text(w: &mut SpawnWizard, text: &str) {
        for c in text.chars() {
            w.handle_key(key(KeyCode::Char(c)));
        }
    }

    #[test]
    fn enter_without_a_name_stays_and_says_why() {
        let mut w = wizard(Vec::new());
        assert_eq!(w.handle_key(key(KeyCode::Enter)), WizardOutcome::Stay);
        assert!(w.hint.as_deref().is_some_and(|h| h.starts_with("Name")));
    }

    #[test]
    fn the_cursor_starts_on_the_name_and_enter_submits_a_plan() {
        let mut w = wizard(Vec::new());
        type_text(&mut w, "audit");
        let WizardOutcome::Submit { plan, show } = w.handle_key(key(KeyCode::Enter)) else {
            panic!("no submit");
        };
        assert_eq!(plan.name, "audit");
        assert_eq!(plan.runtime, "agy");
        assert_eq!(plan.workdir, Workdir::AdapterWorktree);
        assert!(!show);
    }

    #[test]
    fn a_preset_fills_the_choices_and_becomes_a_label() {
        let preset = Preset {
            name: "reviewer".into(),
            runtime: Some("claude".into()),
            isolation: Some("scratch".into()),
            role: Some("verifier".into()),
            group: Some("billing".into()),
            memory_mb: Some(4096),
            ..Default::default()
        };
        let mut w = wizard(vec![preset]);
        type_text(&mut w, "check");
        let spec = w.spec();
        assert_eq!(spec.runtime, "claude");
        assert_eq!(spec.isolation, Isolation::Scratch);
        assert_eq!(spec.role, "verifier");
        assert_eq!(spec.group.as_deref(), Some("billing"));
        assert_eq!(spec.memory_mb, 4096);
        assert_eq!(spec.preset.as_deref(), Some("reviewer"));
    }

    #[test]
    fn the_path_field_is_reached_only_for_an_existing_directory() {
        let mut w = wizard(Vec::new());
        w.handle_key(key(KeyCode::Tab));
        assert_eq!(w.current(), Field::Isolation);
        w.handle_key(key(KeyCode::Tab));
        assert_eq!(w.current(), Field::Runtime);
        w.handle_key(key(KeyCode::BackTab));
        w.handle_key(key(KeyCode::Right));
        w.handle_key(key(KeyCode::Tab));
        assert_eq!(w.current(), Field::Path);
    }

    #[test]
    fn a_paste_lands_in_the_text_field_as_one_line_without_control_characters() {
        let mut w = wizard(Vec::new());
        w.paste("au\x1b[31mdit\nrm -rf");
        assert!(!w.name.contains('\n'));
        assert!(!w.name.contains('\x1b'));
        assert_eq!(w.handle_key(key(KeyCode::Enter)), WizardOutcome::Stay);
    }

    #[test]
    fn letters_typed_on_a_choice_field_change_nothing() {
        let mut w = wizard(Vec::new());
        w.handle_key(key(KeyCode::Tab));
        type_text(&mut w, "xyz");
        assert_eq!(w.spec().name, "");
        assert_eq!(w.spec().isolation, Isolation::Worktree);
    }

    #[test]
    fn presets_are_read_from_the_launcher_file_and_nameless_ones_dropped() {
        let path =
            std::env::temp_dir().join(format!("pmcp-tui-presets-{}.json", std::process::id()));
        std::fs::write(
            &path,
            r#"[{"name":"w","runtime":"codex","memoryMb":2048},{"runtime":"claude"}]"#,
        )
        .unwrap();
        let presets = read_presets(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        assert_eq!(presets.len(), 1);
        assert_eq!(presets[0].memory_mb, Some(2048));
    }
}
