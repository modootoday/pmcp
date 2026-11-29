use crate::copy_mode::{CopyMode, CopyOutcome};
pub use crate::events::{Effect, Event, Failure, Panel, Phase, SessionInfo};
use crate::input;
use crate::keys::{KeymapPreset, Keys, Outcome};
use crate::layout::{LayoutConfig, LayoutKind, plan_with};
use crate::modals::{
    LifecycleModal, LifecycleOp, LifecycleOutcome, PaletteModal, PaletteOutcome, SpawnModal,
    SpawnOutcome, SwapModal, SwapOutcome,
};
use crate::screen;
use crate::sysmon::{SparklineHistory, SystemSnapshot};
use crate::theme::{GroupBy, ThemeKind};
use std::collections::{BTreeSet, HashMap, VecDeque};

// The whole workspace as data: events in, effects out. The terminal, pmcp-pty and the pmcp CLI
// are reached only through effects, so tests drive every transition without either.
pub(crate) struct Attached {
    pub serial: u64,
    pub id: String,
    pub writable: bool,
}

pub struct ExtraSlot {
    pub id: String,
    pub serial: u64,
    pub parser: vt100::Parser,
}

pub struct App {
    pub sessions: Vec<SessionInfo>,
    pub target: Option<String>,
    pub phase: Phase,
    pub panel: Panel,
    pub failure: Option<Failure>,
    pub cols: u16,
    pub rows: u16,
    pub parser: Option<vt100::Parser>,
    pub history: Vec<String>,
    pub history_top: usize,
    pub mailbox: Vec<String>,
    pub mailbox_selected: usize,
    pub mailbox_reply: Option<String>,
    pub mailbox_configured: bool,
    pub layout: LayoutConfig,
    pub focused_slot: usize,
    pub dual_worker: Option<String>,
    pub extra_slots: Vec<ExtraSlot>,
    pub approval_selected: usize,
    pub dock_scroll: usize,
    pub dock_active_only: bool,
    pub last_worker: Option<String>,
    pub auto_control_main: bool,
    pub fit_width: bool,
    pub mouse_enabled: bool,
    pub notify_on_dialog: bool,
    pub copy_mode: Option<CopyMode>,
    pub palette: Option<PaletteModal>,
    pub swap_modal: Option<SwapModal>,
    pub spawn_modal: Option<SpawnModal>,
    pub lifecycle_modal: Option<LifecycleModal>,
    pub notice: Option<String>,
    pub theme: ThemeKind,
    pub group_by: GroupBy,
    pub dock_idle_collapsed: bool,
    pub git_pills: HashMap<String, String>,
    pub git_diff: Vec<String>,
    pub git_diff_top: usize,
    pub sysmon: Option<SystemSnapshot>,
    pub sysmon_history: SparklineHistory,
    pub sysmon_selected: usize,
    pub event_ticker: VecDeque<String>,
    pub keys: Keys,
    pub(crate) attached: Option<Attached>,
    pub(crate) serial: u64,
    pub(crate) token: Option<String>,
    pub(crate) pending: Option<crate::keys::Action>,
    pub(crate) pending_focus_control: Option<String>,
    pub(crate) pre_resize: Option<(String, u16, u16)>,
    pub(crate) prev_dialogs: BTreeSet<String>,
    pub(crate) ticks: u32,
}

impl App {
    pub fn new(cols: u16, rows: u16) -> App {
        App {
            sessions: Vec::new(),
            target: None,
            phase: Phase::ReadOnly,
            panel: Panel::Native,
            failure: None,
            cols,
            rows,
            parser: None,
            history: Vec::new(),
            history_top: 0,
            mailbox: Vec::new(),
            mailbox_selected: 0,
            mailbox_reply: None,
            mailbox_configured: false,
            layout: LayoutConfig::default(),
            focused_slot: 0,
            dual_worker: None,
            extra_slots: Vec::new(),
            approval_selected: 0,
            dock_scroll: 0,
            dock_active_only: false,
            last_worker: None,
            auto_control_main: false,
            fit_width: false,
            mouse_enabled: true,
            notify_on_dialog: false,
            copy_mode: None,
            palette: None,
            swap_modal: None,
            spawn_modal: None,
            lifecycle_modal: None,
            notice: None,
            theme: ThemeKind::Dark,
            group_by: GroupBy::Status,
            dock_idle_collapsed: false,
            git_pills: HashMap::new(),
            git_diff: Vec::new(),
            git_diff_top: 0,
            sysmon: None,
            sysmon_history: SparklineHistory::default(),
            sysmon_selected: 0,
            event_ticker: VecDeque::new(),
            keys: Keys::default(),
            attached: None,
            serial: 0,
            token: None,
            pending: None,
            pending_focus_control: None,
            pre_resize: None,
            prev_dialogs: BTreeSet::new(),
            ticks: 0,
        }
    }

    pub fn configure_keys(&mut self, preset: KeymapPreset, prefix: char) {
        self.keys = Keys::with_config(preset, prefix);
    }

    pub fn main(&self) -> Option<&SessionInfo> {
        self.sessions.iter().find(|s| s.main)
    }

    pub fn workers(&self) -> Vec<&SessionInfo> {
        let priority = |s: &SessionInfo| -> u8 {
            if !s.alive {
                3
            } else if s.status == "dialog" {
                0
            } else if matches!(s.status.as_str(), "busy" | "starting" | "working") {
                1
            } else {
                2
            }
        };
        let mut list: Vec<&SessionInfo> = self
            .sessions
            .iter()
            .filter(|s| !s.main)
            .filter(|s| {
                !self.dock_active_only
                    || (s.alive
                        && matches!(
                            s.status.as_str(),
                            "dialog" | "busy" | "starting" | "working"
                        ))
            })
            .collect();
        list.sort_by_key(|s| priority(s));
        list
    }

    pub fn target_info(&self) -> Option<&SessionInfo> {
        let id = self.target.as_ref()?;
        self.sessions.iter().find(|s| &s.id == id)
    }

    pub fn slot_rect(&self) -> Option<ratatui::layout::Rect> {
        let p = plan_with(self.cols, self.rows, self.layout).ok()?;
        let idx = match self.layout.kind {
            LayoutKind::DualVertical | LayoutKind::DualHorizontal => {
                self.focused_slot.min(p.panes.len().saturating_sub(1))
            }
            _ => 0,
        };
        p.panes.get(idx).copied().or(Some(p.main))
    }

    /// The focused pane's size, which a controlled session is resized to.
    pub fn pane(&self) -> Option<(u16, u16)> {
        self.slot_rect().map(|r| (r.width, r.height))
    }

    /// The session's cursor, shown only while this view holds control of it.
    pub fn cursor(&self) -> Option<ratatui::layout::Position> {
        let rect = self.slot_rect()?;
        let shown = self.phase == Phase::Controlled
            && self.panel == Panel::Native
            && self.layout.kind != LayoutKind::Wall;
        screen::cursor(self.parser.as_ref()?.screen(), rect).filter(|_| shown)
    }

    /// The lease token while control is held or being given back.
    pub fn held_token(&self) -> Option<String> {
        self.token.clone()
    }

    /// Original session size recorded before this view resized it, for restore on detach.
    pub fn restore_size(&self) -> Option<(String, u16, u16)> {
        self.pre_resize.clone()
    }

    pub(crate) fn record_pre_resize(&mut self, id: &str) {
        if self.pre_resize.as_ref().is_some_and(|(sid, _, _)| sid == id) {
            return;
        }
        if let Some(info) = self.sessions.iter().find(|s| s.id == id) {
            self.pre_resize = Some((id.to_string(), info.cols, info.rows));
        }
    }

    pub(crate) fn restore_pre_resize(&mut self, id: &str) -> Option<Effect> {
        let (sid, cols, rows) = self.pre_resize.take_if(|(sid, _, _)| sid == id)?;
        Some(Effect::ResizePty {
            id: sid,
            cols,
            rows,
        })
    }

    pub fn update(&mut self, event: Event) -> Vec<Effect> {
        match event {
            Event::Key(k) => match self.keys.feed(k) {
                Outcome::Action(a) => self.act(a),
                Outcome::Forward(k) if self.panel == Panel::ApprovalQueue => self.approval_key(k),
                Outcome::Forward(k) if self.panel == Panel::Help => {
                    if matches!(
                        k.code,
                        crossterm::event::KeyCode::Esc | crossterm::event::KeyCode::Char('q')
                    ) {
                        self.panel = Panel::Native;
                    }
                    Vec::new()
                }
                Outcome::Forward(k) if self.panel == Panel::CopyMode => self.copy_mode_key(k),
                Outcome::Forward(k) if self.panel == Panel::Palette => self.palette_key(k),
                Outcome::Forward(k) if self.panel == Panel::SwapModal => self.swap_modal_key(k),
                Outcome::Forward(k) if self.panel == Panel::SpawnModal => self.spawn_modal_key(k),
                Outcome::Forward(k) if self.panel == Panel::LifecycleMenu => {
                    self.lifecycle_modal_key(k)
                }
                Outcome::Forward(k) if self.panel == Panel::GitDiff => self.git_diff_key(k),
                Outcome::Forward(k) if self.panel == Panel::SystemMonitor => {
                    self.sysmon_key(k)
                }
                Outcome::Forward(k) if matches!(self.panel, Panel::History | Panel::Mailbox) => {
                    self.panel_key(k)
                }
                Outcome::Forward(k) if self.layout.kind == LayoutKind::Wall => self.wall_key(k),
                Outcome::Forward(k) => match (&self.attached, &self.parser) {
                    (Some(a), Some(p)) if a.writable && self.phase == Phase::Controlled => {
                        let bytes = input::encode(&k, p.screen().application_cursor());
                        let serial = a.serial;
                        bytes
                            .map(|bytes| Effect::Input { serial, bytes })
                            .into_iter()
                            .collect()
                    }
                    // Not holding control: q detaches cleanly; other keys go nowhere.
                    _ if self.phase == Phase::ReadOnly
                        && k.code == crossterm::event::KeyCode::Char('q')
                        && k.modifiers.is_empty() =>
                    {
                        vec![Effect::Quit]
                    }
                    _ => Vec::new(),
                },
                Outcome::Nothing => Vec::new(),
            },
            Event::Mouse(m) => self.on_mouse(m),
            Event::Paste(text) => match (&self.attached, &self.parser) {
                (Some(a), Some(p))
                    if a.writable
                        && self.phase == Phase::Controlled
                        && self.panel == Panel::Native
                        && self.layout.kind != LayoutKind::Wall =>
                {
                    let bytes = input::paste(&text, p.screen().bracketed_paste());
                    vec![Effect::Input {
                        serial: a.serial,
                        bytes,
                    }]
                }
                _ => Vec::new(),
            },
            Event::Sessions(list) => self.on_sessions(list),
            Event::Output { serial, bytes } => {
                if self.attached.as_ref().is_some_and(|a| a.serial == serial)
                    && let Some(p) = self.parser.as_mut()
                {
                    p.process(&bytes);
                } else if let Some(slot) = self.extra_slots.iter_mut().find(|s| s.serial == serial)
                {
                    slot.parser.process(&bytes);
                }
                Vec::new()
            }
            Event::Closed { serial } => self.closed(serial),
            Event::Resize { cols, rows } => {
                (self.cols, self.rows) = (cols, rows);
                self.resized()
            }
            Event::Failed(f) => {
                self.failure = Some(f);
                Vec::new()
            }
            Event::History { id, text } => self.show_history(id, &text),
            Event::Mailbox(lines) => self.show_mailbox(lines),
            Event::QuickAnswerDone { .. } => {
                self.failure = None;
                Vec::new()
            }
            Event::QuickAnswerStale { id } => {
                self.failure = Some(Failure::new(
                    "approval",
                    "screen_hash_changed",
                    format!(
                        "Screen changed on {} before quick-answer; aborted and refreshed.",
                        crate::summary::safe(&id)
                    ),
                ));
                Vec::new()
            }
            Event::OpNotice(msg) => {
                self.failure = None;
                self.push_ticker(msg.clone());
                self.notice = Some(msg);
                Vec::new()
            }
            Event::GitDiff { id, lines } => {
                self.git_diff = lines;
                self.git_diff_top = 0;
                self.panel = Panel::GitDiff;
                self.push_ticker(format!("diff loaded for {}", crate::summary::safe(&id)));
                Vec::new()
            }
            Event::GitPills(pills) => {
                self.git_pills = pills;
                for s in &mut self.sessions {
                    if let Some(p) = self.git_pills.get(&s.id) {
                        s.git_pill = Some(p.clone());
                    }
                }
                Vec::new()
            }
            Event::SystemStats(snap) => {
                self.sysmon_history.push(&snap);
                self.sysmon = Some(snap);
                Vec::new()
            }
            other => self.control_event(other),
        }
    }

    fn on_sessions(&mut self, list: Vec<SessionInfo>) -> Vec<Effect> {
        let mut effects = Vec::new();
        let current_dialogs: BTreeSet<String> = list
            .iter()
            .filter(|s| s.alive && s.status == "dialog" && !s.main)
            .map(|s| s.id.clone())
            .collect();
        if self.notify_on_dialog
            && current_dialogs
                .iter()
                .any(|id| !self.prev_dialogs.contains(id))
        {
            effects.push(Effect::Bell);
        }
        for s in &list {
            if s.alive && s.status == "dialog" && !self.prev_dialogs.contains(&s.id) {
                self.push_ticker(format!("dialog: {} ({})", s.name, s.runtime));
            }
        }
        self.prev_dialogs = current_dialogs;
        self.sessions = list;
        for s in &mut self.sessions {
            if s.git_pill.is_none()
                && let Some(p) = self.git_pills.get(&s.id)
            {
                s.git_pill = Some(p.clone());
            }
        }
        if self.phase != Phase::ReadOnly {
            effects.extend(self.renew_tick());
            effects.extend(self.sync_extra_slots());
            return effects;
        }
        let keep = self.target_info().is_some_and(|s| s.alive);
        let target = match keep {
            true => self.target.clone(),
            false => self.main().map(|m| m.id.clone()),
        };
        effects.extend(self.retarget(target));
        effects.extend(self.sync_extra_slots());
        if self.auto_control_main
            && self.phase == Phase::ReadOnly
            && self.panel == Panel::Native
            && self.layout.kind != LayoutKind::Wall
            && self
                .target_info()
                .is_some_and(|s| s.main && s.alive && s.status != "busy")
        {
            effects.extend(self.acquire());
        }
        effects
    }

    pub(crate) fn wall_sessions(&self) -> Vec<&SessionInfo> {
        let mut out = Vec::new();
        if let Some(m) = self.main().filter(|s| s.alive) {
            out.push(m);
        }
        for s in self.sessions.iter().filter(|s| s.alive && !s.main) {
            if out.len() >= 4 {
                break;
            }
            out.push(s);
        }
        out
    }

    fn wall_key(&mut self, k: crossterm::event::KeyEvent) -> Vec<Effect> {
        let crossterm::event::KeyCode::Char(c @ '1'..='4') = k.code else {
            return Vec::new();
        };
        let idx = (c as usize) - ('1' as usize);
        let picked = self.wall_sessions().get(idx).map(|s| s.id.clone());
        if let Some(id) = picked {
            self.layout.kind = LayoutKind::Zoom;
            self.focused_slot = 0;
            let mut effects = self.retarget(Some(id));
            effects.extend(self.sync_extra_slots());
            return effects;
        }
        Vec::new()
    }

    // Shows a session read-only: a fresh attach gives a full repaint, so the parser starts at the
    // session's size and follows it when the session is resized elsewhere.
    pub(crate) fn retarget(&mut self, target: Option<String>) -> Vec<Effect> {
        let mut effects = Vec::new();
        let info = target
            .as_ref()
            .and_then(|id| self.sessions.iter().find(|s| &s.id == id))
            .cloned();
        let same = self.attached.as_ref().map(|a| &a.id) == target.as_ref();
        if same {
            if let (Some(p), Some(s)) = (self.parser.as_mut(), &info) {
                screen::resize(p, s.rows, s.cols);
            }
            return effects;
        }
        if let Some(a) = self.attached.take() {
            effects.push(Effect::Detach { serial: a.serial });
        }
        if let Some(prev_id) = self.target.clone()
            && Some(&prev_id) != target.as_ref()
            && let Some(restore) = self.restore_pre_resize(&prev_id)
        {
            effects.push(restore);
        }
        if let Some(prev) = self.target_info().filter(|s| !s.main).map(|s| s.id.clone())
            && Some(&prev) != target.as_ref()
        {
            self.last_worker = Some(prev);
        }
        self.target = target;
        self.parser = None;
        if let Some(s) = info.filter(|s| s.alive) {
            self.serial += 1;
            self.parser = Some(screen::parser(s.rows, s.cols));
            self.attached = Some(Attached {
                serial: self.serial,
                id: s.id.clone(),
                writable: false,
            });
            effects.push(Effect::Attach {
                id: s.id,
                serial: self.serial,
                read_only: true,
                size: None,
                lease: None,
            });
            if self.fit_width {
                effects.extend(self.fit_current_width());
            }
        }
        effects
    }

    pub(crate) fn sync_extra_slots(&mut self) -> Vec<Effect> {
        let mut desired: Vec<String> = Vec::new();
        match self.layout.kind {
            LayoutKind::Single | LayoutKind::Zoom => {}
            LayoutKind::DualVertical | LayoutKind::DualHorizontal => {
                let main_id = self.main().filter(|s| s.alive).map(|s| s.id.clone());
                let worker_id = self
                    .dual_worker
                    .clone()
                    .filter(|id| {
                        self.sessions
                            .iter()
                            .any(|s| &s.id == id && s.alive && !s.main)
                    })
                    .or_else(|| {
                        self.workers()
                            .into_iter()
                            .find(|w| w.alive)
                            .map(|w| w.id.clone())
                    });
                self.dual_worker = worker_id.clone();
                for candidate in [main_id, worker_id].into_iter().flatten() {
                    if Some(&candidate) != self.target.as_ref() && !desired.contains(&candidate) {
                        desired.push(candidate);
                    }
                }
            }
            LayoutKind::Wall => {
                for s in self.wall_sessions() {
                    if Some(&s.id) != self.target.as_ref() && !desired.contains(&s.id) {
                        desired.push(s.id.clone());
                    }
                }
            }
        }
        let mut effects = Vec::new();
        let mut kept = Vec::new();
        for mut slot in self.extra_slots.drain(..) {
            let alive_info = self
                .sessions
                .iter()
                .find(|s| s.id == slot.id && s.alive)
                .cloned();
            if desired.contains(&slot.id)
                && let Some(info) = alive_info
            {
                screen::resize(&mut slot.parser, info.rows, info.cols);
                kept.push(slot);
            } else {
                effects.push(Effect::Detach {
                    serial: slot.serial,
                });
            }
        }
        for id in desired {
            if kept.iter().any(|s| s.id == id) {
                continue;
            }
            if let Some(info) = self
                .sessions
                .iter()
                .find(|s| s.id == id && s.alive)
                .cloned()
            {
                self.serial += 1;
                let serial = self.serial;
                kept.push(ExtraSlot {
                    id: info.id.clone(),
                    serial,
                    parser: screen::parser(info.rows, info.cols),
                });
                effects.push(Effect::Attach {
                    id: info.id,
                    serial,
                    read_only: true,
                    size: None,
                    lease: None,
                });
            }
        }
        self.extra_slots = kept;
        effects
    }

    pub(crate) fn focus_and_control(&mut self, id: String) -> Vec<Effect> {
        if self.phase == Phase::ReadOnly {
            let mut effects = self.retarget(Some(id));
            effects.extend(self.sync_extra_slots());
            effects.extend(self.acquire());
            return effects;
        }
        if matches!(self.phase, Phase::Controlled | Phase::Connecting) {
            self.pending_focus_control = Some(id);
            return self.begin_release(None);
        }
        self.fail(
            "control",
            "control_in_progress",
            "Wait for the control change to finish.",
        )
    }

    // A dropped stream while read-only is attached again on the next list; while controlling,
    // the lease is still held and is given back.
    fn closed(&mut self, serial: u64) -> Vec<Effect> {
        if let Some(pos) = self.extra_slots.iter().position(|s| s.serial == serial) {
            self.extra_slots.remove(pos);
            return Vec::new();
        }
        if !self.attached.as_ref().is_some_and(|a| a.serial == serial) {
            return Vec::new();
        }
        self.attached = None;
        match self.phase {
            Phase::Controlled | Phase::Connecting => {
                self.failure = Some(Failure::new("control", "writer_lost", WRITER_LOST));
                self.begin_release(None)
            }
            _ => Vec::new(),
        }
    }

    pub(crate) fn resized(&mut self) -> Vec<Effect> {
        let (Some((cols, rows)), Some(id)) = (self.pane(), self.target.clone()) else {
            return Vec::new();
        };
        if self.phase != Phase::Controlled && !self.fit_width {
            return Vec::new();
        }
        self.record_pre_resize(&id);
        if let Some(p) = self.parser.as_mut() {
            screen::resize(p, rows, cols);
        }
        vec![Effect::ResizePty { id, cols, rows }]
    }

    pub(crate) fn fit_current_width(&mut self) -> Vec<Effect> {
        let (Some((cols, rows)), Some(id)) = (self.pane(), self.target.clone()) else {
            return Vec::new();
        };
        if !self.target_info().is_some_and(|s| s.alive) {
            return Vec::new();
        }
        self.record_pre_resize(&id);
        if let Some(p) = self.parser.as_mut() {
            screen::resize(p, rows, cols);
        }
        vec![Effect::ResizePty { id, cols, rows }]
    }

    pub(crate) fn enter_copy_mode(&mut self) {
        let view_h = self.pane().map_or(24, |(_, r)| r as usize);
        let Some(p) = self.parser.as_mut() else {
            return;
        };
        let lines = screen::extract_lines(p);
        self.copy_mode = Some(CopyMode::enter(lines, view_h));
        self.panel = Panel::CopyMode;
    }

    fn copy_mode_key(&mut self, k: crossterm::event::KeyEvent) -> Vec<Effect> {
        let view_h = self.pane().map_or(24, |(_, r)| r as usize);
        let Some(cm) = self.copy_mode.as_mut() else {
            self.panel = Panel::Native;
            return Vec::new();
        };
        match cm.handle_key(k, view_h) {
            CopyOutcome::Stay => Vec::new(),
            CopyOutcome::Exit => {
                self.copy_mode = None;
                self.panel = Panel::Native;
                Vec::new()
            }
            CopyOutcome::Copy(text) => vec![Effect::CopyClipboard(text)],
        }
    }

    fn palette_key(&mut self, k: crossterm::event::KeyEvent) -> Vec<Effect> {
        let Some(p) = self.palette.as_mut() else {
            self.panel = Panel::Native;
            return Vec::new();
        };
        match p.handle_key(k, &self.sessions) {
            PaletteOutcome::Stay => Vec::new(),
            PaletteOutcome::Close => {
                self.palette = None;
                self.panel = Panel::Native;
                Vec::new()
            }
            PaletteOutcome::FocusSession(id) => {
                self.palette = None;
                self.panel = Panel::Native;
                if matches!(
                    self.layout.kind,
                    LayoutKind::DualVertical | LayoutKind::DualHorizontal
                ) {
                    if self.main().is_some_and(|m| m.id == id) {
                        self.focused_slot = 0;
                    } else {
                        self.dual_worker = Some(id.clone());
                        self.focused_slot = 1;
                    }
                }
                let mut effects = self.retarget(Some(id));
                effects.extend(self.sync_extra_slots());
                effects
            }
            PaletteOutcome::RunAction(action) => {
                self.palette = None;
                self.panel = Panel::Native;
                self.act(action)
            }
        }
    }

    fn swap_modal_key(&mut self, k: crossterm::event::KeyEvent) -> Vec<Effect> {
        let Some(sw) = self.swap_modal.as_mut() else {
            self.panel = Panel::Native;
            return Vec::new();
        };
        match sw.handle_key(k) {
            SwapOutcome::Stay => Vec::new(),
            SwapOutcome::Close => {
                self.swap_modal = None;
                self.panel = Panel::Native;
                Vec::new()
            }
            SwapOutcome::Submit {
                id,
                name,
                target_runtime,
                archive,
                model,
            } => {
                self.swap_modal = None;
                self.panel = Panel::Native;
                vec![Effect::SwapProvider {
                    id,
                    name,
                    target_runtime,
                    archive,
                    model,
                }]
            }
        }
    }

    fn spawn_modal_key(&mut self, k: crossterm::event::KeyEvent) -> Vec<Effect> {
        let Some(sp) = self.spawn_modal.as_mut() else {
            self.panel = Panel::Native;
            return Vec::new();
        };
        match sp.handle_key(k) {
            SpawnOutcome::Stay => Vec::new(),
            SpawnOutcome::Close => {
                self.spawn_modal = None;
                self.panel = Panel::Native;
                Vec::new()
            }
            SpawnOutcome::Submit { name, runtime, cwd } => {
                self.spawn_modal = None;
                self.panel = Panel::Native;
                vec![Effect::SpawnWorker { name, runtime, cwd }]
            }
        }
    }

    fn lifecycle_modal_key(&mut self, k: crossterm::event::KeyEvent) -> Vec<Effect> {
        let Some(lc) = self.lifecycle_modal.as_mut() else {
            self.panel = Panel::Native;
            return Vec::new();
        };
        match lc.handle_key(k) {
            LifecycleOutcome::Stay => Vec::new(),
            LifecycleOutcome::Close => {
                self.lifecycle_modal = None;
                self.panel = Panel::Native;
                Vec::new()
            }
            LifecycleOutcome::Execute { id, op } => {
                self.lifecycle_modal = None;
                self.panel = Panel::Native;
                match op {
                    LifecycleOp::DetachAll => vec![Effect::Lifecycle {
                        id,
                        op: "detach".into(),
                    }],
                    LifecycleOp::StopSigterm => vec![Effect::Lifecycle {
                        id,
                        op: "kill".into(),
                    }],
                    LifecycleOp::RemoveExited => vec![Effect::Lifecycle {
                        id,
                        op: "remove".into(),
                    }],
                    LifecycleOp::FitWidth => self.fit_current_width(),
                }
            }
        }
    }

    fn on_mouse(&mut self, m: crossterm::event::MouseEvent) -> Vec<Effect> {
        use crossterm::event::{MouseButton, MouseEventKind};
        let view_h = self.pane().map_or(24, |(_, r)| r as usize);
        match m.kind {
            MouseEventKind::ScrollUp => {
                if self.panel == Panel::CopyMode
                    && let Some(cm) = self.copy_mode.as_mut()
                {
                    cm.scroll_up(3, view_h);
                } else if self.panel == Panel::Native && self.layout.kind != LayoutKind::Wall {
                    self.enter_copy_mode();
                    if let Some(cm) = self.copy_mode.as_mut() {
                        cm.scroll_up(3, view_h);
                    }
                } else if self.panel == Panel::History {
                    self.history_top = self.history_top.saturating_sub(3);
                }
                Vec::new()
            }
            MouseEventKind::ScrollDown => {
                if self.panel == Panel::CopyMode
                    && let Some(cm) = self.copy_mode.as_mut()
                {
                    if cm.scroll_down(3, view_h) {
                        self.copy_mode = None;
                        self.panel = Panel::Native;
                    }
                } else if self.panel == Panel::History {
                    self.history_top = self
                        .history_top
                        .saturating_add(3)
                        .min(self.history.len().saturating_sub(1));
                }
                Vec::new()
            }
            MouseEventKind::Down(MouseButton::Left) => {
                let Ok(p) = plan_with(self.cols, self.rows, self.layout) else {
                    return Vec::new();
                };
                let (x, y) = (m.column, m.row);
                if let Some(dock) = p.dock
                    && x >= dock.x
                    && x < dock.x + dock.width
                    && y > dock.y
                    && y < dock.y + dock.height
                {
                    let row_idx = (y - dock.y - 1) as usize + self.dock_scroll;
                    if let Some(id) = self.workers().get(row_idx).map(|w| w.id.clone()) {
                        let pick = crate::keys::Action::Observe(Some(row_idx + 1));
                        if self.workers().get(row_idx).is_some_and(|w| w.id == id) {
                            return self.act(pick);
                        }
                    }
                    return Vec::new();
                }
                if self.panel == Panel::CopyMode
                    && let Some(rect) = p.panes.first()
                    && x >= rect.x
                    && x < rect.x + rect.width
                    && y >= rect.y
                    && y < rect.y + rect.height
                    && let Some(cm) = self.copy_mode.as_mut()
                {
                    cm.click_row((y - rect.y) as usize, (x - rect.x) as usize);
                    return Vec::new();
                }
                if matches!(
                    self.layout.kind,
                    LayoutKind::DualVertical | LayoutKind::DualHorizontal
                ) && p.panes.len() >= 2
                {
                    for (idx, rect) in p.panes.iter().take(2).enumerate() {
                        if x >= rect.x
                            && x < rect.x + rect.width
                            && y >= rect.y
                            && y < rect.y + rect.height
                            && idx != self.focused_slot
                        {
                            return self.act(crate::keys::Action::FocusNextPane);
                        }
                    }
                }
                Vec::new()
            }
            MouseEventKind::Drag(MouseButton::Left) => {
                if self.panel == Panel::CopyMode
                    && let Ok(p) = plan_with(self.cols, self.rows, self.layout)
                    && let Some(rect) = p.panes.first()
                    && let Some(cm) = self.copy_mode.as_mut()
                {
                    let rel_y = m.row.saturating_sub(rect.y) as usize;
                    let rel_x = m.column.saturating_sub(rect.x) as usize;
                    cm.drag_to(rel_y, rel_x);
                }
                Vec::new()
            }
            MouseEventKind::Up(MouseButton::Left) => {
                if self.panel == Panel::CopyMode
                    && let Some(cm) = self.copy_mode.as_mut()
                    && let Some(text) = cm.finish_drag_copy()
                {
                    return vec![Effect::CopyClipboard(text)];
                }
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    pub(crate) fn push_ticker(&mut self, msg: String) {
        if self.event_ticker.len() >= 32 {
            self.event_ticker.pop_front();
        }
        self.event_ticker.push_back(msg);
    }

    fn git_diff_key(&mut self, k: crossterm::event::KeyEvent) -> Vec<Effect> {
        use crossterm::event::KeyCode;
        let page = self.pane().map_or(20, |(_, r)| r as usize).max(1);
        let last = self.git_diff.len().saturating_sub(page);
        match k.code {
            KeyCode::Esc | KeyCode::Char('q') => self.panel = Panel::Native,
            KeyCode::Up | KeyCode::Char('k') => {
                self.git_diff_top = self.git_diff_top.saturating_sub(1);
            }
            KeyCode::Down | KeyCode::Char('j') => {
                self.git_diff_top = (self.git_diff_top + 1).min(last);
            }
            KeyCode::PageUp => self.git_diff_top = self.git_diff_top.saturating_sub(page),
            KeyCode::PageDown => self.git_diff_top = (self.git_diff_top + page).min(last),
            KeyCode::Home | KeyCode::Char('g') => self.git_diff_top = 0,
            KeyCode::End | KeyCode::Char('G') => self.git_diff_top = last,
            _ => {}
        }
        Vec::new()
    }

    fn sysmon_key(&mut self, k: crossterm::event::KeyEvent) -> Vec<Effect> {
        use crossterm::event::KeyCode;
        let count = self.sysmon.as_ref().map_or(0, |s| s.agents.len());
        match k.code {
            KeyCode::Esc | KeyCode::Char('q') => self.panel = Panel::Native,
            KeyCode::Up | KeyCode::Char('k') => {
                self.sysmon_selected = self.sysmon_selected.saturating_sub(1);
            }
            KeyCode::Down | KeyCode::Char('j') if count > 0 => {
                self.sysmon_selected = (self.sysmon_selected + 1).min(count - 1);
            }
            KeyCode::Enter => {
                if let Some(id) = self
                    .sysmon
                    .as_ref()
                    .and_then(|s| s.agents.get(self.sysmon_selected))
                    .map(|a| a.id.clone())
                {
                    self.panel = Panel::Native;
                    let mut effects = self.retarget(Some(id));
                    effects.extend(self.sync_extra_slots());
                    return effects;
                }
            }
            _ => {}
        }
        Vec::new()
    }
}

const WRITER_LOST: &str =
    "The writable attach closed; control is being given back. No input is replayed.";
