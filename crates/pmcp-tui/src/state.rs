use crate::copy_mode::{CopyMode, CopyOutcome};
pub use crate::events::{Effect, Event, Failure, Panel, Phase, SessionInfo};
use crate::input;
use crate::keys::{KeymapPreset, Keys, Outcome};
use crate::layout::{
    LayoutConfig, LayoutKind, MAX_DOCK_COLS, MIN_DOCK_COLS, dock_sections, failure_toast_rect,
    pane_inner, plan_with,
};
use crate::modals::{
    LifecycleModal, LifecycleOp, LifecycleOutcome, PaletteModal, PaletteOutcome, SwapModal,
    SwapOutcome,
};
use crate::screen;
use crate::spawn_wizard::{Preset, SpawnWizard, WizardOutcome};
use crate::summary::{FleetHit, bottom_bar_line, compact_tab_strip, fleet_hit_at, top_bar_line};
use crate::sysmon::{SparklineHistory, SysmonSort, SystemSnapshot, sorted_agents};
use crate::theme::{GroupBy, ThemeKind};
use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::path::PathBuf;
use std::time::{Duration, Instant};

const DOUBLE_CLICK_WINDOW: Duration = Duration::from_millis(650);
const NOTICE_TTL: Duration = Duration::from_secs(5);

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
    pub ascii_borders: bool,
    pub reduce_motion: bool,
    pub no_color: bool,
    pub copy_mode: Option<CopyMode>,
    pub palette: Option<PaletteModal>,
    pub swap_modal: Option<SwapModal>,
    pub spawn_modal: Option<SpawnWizard>,
    pub spawn_presets: Vec<Preset>,
    pub project_root: PathBuf,
    pub shell: String,
    pub host_labels: BTreeMap<String, String>,
    // A desk spawned with show: retargeted read-only once the session list carries it.
    pub(crate) show_when_listed: Option<String>,
    pub lifecycle_modal: Option<LifecycleModal>,
    pub notice: Option<String>,
    pub(crate) notice_at: Option<Instant>,
    pub theme: ThemeKind,
    pub group_by: GroupBy,
    pub dock_idle_collapsed: bool,
    pub git_pills: HashMap<String, String>,
    pub git_diff: Vec<String>,
    pub git_diff_top: usize,
    pub sysmon: Option<SystemSnapshot>,
    pub sysmon_history: SparklineHistory,
    pub sysmon_selected: usize,
    pub sysmon_sort: SysmonSort,
    pub last_dock_scroll: Option<usize>,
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
    pub(crate) last_fleet_click: Option<(String, Instant)>,
    pub(crate) dragging_dock_border: bool,
    pub(crate) pane_drag: Option<((usize, usize), (usize, usize))>,
    last_ticker_raw: Option<String>,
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
            ascii_borders: false,
            reduce_motion: false,
            no_color: false,
            copy_mode: None,
            palette: None,
            swap_modal: None,
            spawn_modal: None,
            spawn_presets: Vec::new(),
            project_root: PathBuf::from("."),
            shell: "sh".into(),
            host_labels: BTreeMap::new(),
            show_when_listed: None,
            lifecycle_modal: None,
            notice: None,
            notice_at: None,
            theme: ThemeKind::Dark,
            group_by: GroupBy::Status,
            dock_idle_collapsed: false,
            git_pills: HashMap::new(),
            git_diff: Vec::new(),
            git_diff_top: 0,
            sysmon: None,
            sysmon_history: SparklineHistory::default(),
            sysmon_selected: 0,
            sysmon_sort: SysmonSort::Rss,
            last_dock_scroll: None,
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
            last_fleet_click: None,
            dragging_dock_border: false,
            pane_drag: None,
            last_ticker_raw: None,
        }
    }

    pub fn configure_keys(&mut self, preset: KeymapPreset, prefix: char) {
        self.keys = Keys::with_config(preset, prefix);
    }

    pub fn main(&self) -> Option<&SessionInfo> {
        self.sessions.iter().find(|s| s.main)
    }

    pub fn fleet_order(&self) -> Vec<&SessionInfo> {
        let mut out = Vec::with_capacity(self.sessions.len());
        if let Some(m) = self.main() {
            out.push(m);
        }
        out.extend(self.workers());
        out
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
        let outer = p.panes.get(idx).copied().unwrap_or(p.main);
        Some(pane_inner(outer))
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

    // Alone when every attach the daemon counts is this cockpit's own. A daemon that reports no
    // viewer count only tells writable attaches apart, so a second cockpit stays unseen there.
    pub(crate) fn sole_viewer(&self, info: &SessionInfo) -> bool {
        let Some(viewers) = info.viewers else {
            return info.humans == Some(0);
        };
        let main = self.attached.iter().filter(|a| a.id == info.id).count();
        let extra = self.extra_slots.iter().filter(|s| s.id == info.id).count();
        viewers <= main + extra
    }

    pub(crate) fn should_auto_resize(&self, info: &SessionInfo) -> bool {
        self.fit_width || self.sole_viewer(info)
    }

    pub(crate) fn record_pre_resize(&mut self, id: &str) {
        if self
            .pre_resize
            .as_ref()
            .is_some_and(|(sid, _, _)| sid == id)
        {
            return;
        }
        if let Some(info) = self.sessions.iter().find(|s| s.id == id)
            && !self.sole_viewer(info)
        {
            self.pre_resize = Some((id.to_string(), info.cols, info.rows));
        }
    }

    pub(crate) fn restore_pre_resize(&mut self, id: &str) -> Option<Effect> {
        let (sid, cols, rows) = self.pre_resize.take_if(|(sid, _, _)| sid == id)?;
        // Never shrink back to a detached external viewer's stale size once pmcp-tui is sole viewer.
        if self
            .sessions
            .iter()
            .find(|s| s.id == sid)
            .is_some_and(|s| self.sole_viewer(s))
        {
            return None;
        }
        Some(Effect::ResizePty {
            id: sid,
            cols,
            rows,
        })
    }

    pub(crate) fn set_notice(&mut self, msg: String) {
        self.notice = Some(msg);
        self.notice_at = Some(Instant::now());
    }

    pub(crate) fn clear_notice(&mut self) {
        self.notice = None;
        self.notice_at = None;
    }

    pub(crate) fn active_notice(&self) -> Option<&str> {
        let msg = self.notice.as_deref()?;
        if self
            .notice_at
            .is_some_and(|at| Instant::now().saturating_duration_since(at) > NOTICE_TTL)
        {
            return None;
        }
        Some(msg)
    }

    pub fn update(&mut self, event: Event) -> Vec<Effect> {
        match event {
            Event::Key(k) => match self.keys.feed(k) {
                Outcome::Action(a) => self.act(a),
                Outcome::Forward(k) if self.panel == Panel::ApprovalQueue => self.approval_key(k),
                Outcome::Forward(k) if self.panel == Panel::Help => {
                    if matches!(
                        k.code,
                        crossterm::event::KeyCode::Esc
                            | crossterm::event::KeyCode::Char('q')
                            | crossterm::event::KeyCode::Char('?')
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
                Outcome::Forward(k) if self.panel == Panel::SystemMonitor => self.sysmon_key(k),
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
                    // Not holding control: q detaches cleanly, Esc clears toast, ? opens help, Space folds IDLE.
                    _ if self.phase == Phase::ReadOnly && k.modifiers.is_empty() => match k.code {
                        crossterm::event::KeyCode::Esc
                            if self.failure.is_some() || self.notice.is_some() =>
                        {
                            self.failure = None;
                            self.clear_notice();
                            Vec::new()
                        }
                        crossterm::event::KeyCode::Char('q') => vec![Effect::Quit],
                        crossterm::event::KeyCode::Char('?') => self.act(crate::keys::Action::Help),
                        crossterm::event::KeyCode::Char(' ') => {
                            self.act(crate::keys::Action::ToggleIdleBucket)
                        }
                        _ => Vec::new(),
                    },
                    _ => Vec::new(),
                },
                Outcome::Nothing => Vec::new(),
            },
            Event::Mouse(m) => self.on_mouse(m),
            Event::Paste(text) if self.panel == Panel::SpawnModal => {
                if let Some(form) = self.spawn_modal.as_mut() {
                    form.paste(&text);
                }
                Vec::new()
            }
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
            Event::Sessions(list) => {
                // A list that arrived answers the last failed list.
                if self.failure.as_ref().is_some_and(|f| f.action == "list") {
                    self.failure = None;
                }
                let mut effects = self.on_sessions(list);
                effects.extend(self.show_spawned());
                effects
            }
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
                self.set_notice(msg);
                Vec::new()
            }
            Event::Spawned { id, notice, show } => {
                self.failure = None;
                self.push_ticker(notice.clone());
                self.set_notice(notice);
                if show {
                    self.show_when_listed = Some(id);
                }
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
                    if let Some(raw) = self.git_pills.get(&s.id) {
                        let (br, pill) = split_git_entry(raw);
                        s.git_branch = br;
                        s.git_pill = pill;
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
        if self
            .notice_at
            .is_some_and(|at| Instant::now().saturating_duration_since(at) > NOTICE_TTL)
        {
            self.clear_notice();
        }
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
                && let Some(raw) = self.git_pills.get(&s.id)
            {
                let (br, pill) = split_git_entry(raw);
                s.git_branch = br;
                s.git_pill = pill;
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
        // With nothing attached and nothing to show, the rest still runs: it puts the last
        // session's size back and takes its screen down.
        if same && target.is_some() {
            if let Some(s) = &info {
                if self.phase == Phase::ReadOnly
                    && s.alive
                    && self.should_auto_resize(s)
                    && let Some((cols, rows)) = self.pane()
                    && (s.cols, s.rows) != (cols, rows)
                {
                    self.record_pre_resize(&s.id);
                    if let Some(p) = self.parser.as_mut() {
                        screen::resize(p, rows, cols);
                    }
                    effects.push(Effect::ResizePty {
                        id: s.id.clone(),
                        cols,
                        rows,
                    });
                } else if let Some(p) = self.parser.as_mut() {
                    screen::resize(p, s.rows, s.cols);
                }
            }
            return effects;
        }
        // Decided while this cockpit's own attach still counts, or it reads as someone else's.
        let restore = self
            .target
            .clone()
            .filter(|prev| Some(prev) != target.as_ref())
            .and_then(|prev| self.restore_pre_resize(&prev));
        if let Some(a) = self.attached.take() {
            effects.push(Effect::Detach { serial: a.serial });
        }
        effects.extend(restore);
        if let Some(prev) = self.target.clone()
            && Some(&prev) != target.as_ref()
        {
            self.last_worker = Some(prev);
            self.last_dock_scroll = Some(self.dock_scroll);
            self.failure = None;
            self.clear_notice();
        }
        self.target = target;
        self.parser = None;
        if let Some(s) = info.filter(|s| s.alive) {
            let should_fit = self.should_auto_resize(&s)
                && self
                    .pane()
                    .is_some_and(|(cols, rows)| (s.cols, s.rows) != (cols, rows));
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
            if should_fit {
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
        let auto_fit = self
            .target_info()
            .is_some_and(|s| s.alive && self.should_auto_resize(s));
        if self.phase != Phase::Controlled && !auto_fit {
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
            WizardOutcome::Stay => Vec::new(),
            WizardOutcome::Close => {
                self.spawn_modal = None;
                self.panel = Panel::Native;
                Vec::new()
            }
            WizardOutcome::Submit { plan, show } => {
                self.spawn_modal = None;
                self.panel = Panel::Native;
                vec![Effect::SpawnDesk { plan, show }]
            }
        }
    }

    // Shown read-only, and only while nothing is controlled: a spawn never takes the keyboard.
    fn show_spawned(&mut self) -> Vec<Effect> {
        let listed = self
            .show_when_listed
            .as_ref()
            .is_some_and(|id| self.sessions.iter().any(|s| &s.id == id));
        if !listed {
            return Vec::new();
        }
        let id = self.show_when_listed.take();
        if self.phase != Phase::ReadOnly || self.panel != Panel::Native {
            return Vec::new();
        }
        self.retarget(id)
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
                // 0. Click anywhere inside the floating ERROR toast to dismiss it.
                if self.failure.is_some()
                    && self.panel == Panel::Native
                    && let Some(toast) = failure_toast_rect(p.main)
                    && x >= toast.x
                    && x < toast.x + toast.width
                    && y >= toast.y
                    && y < toast.y + toast.height
                {
                    self.failure = None;
                    return Vec::new();
                }
                // 1. Top bar clickable [!] dialog badge.
                if y == p.top_bar.y
                    && let (_, Some((d_start, d_end))) = top_bar_line(self, 0)
                    && x >= d_start
                    && x < d_end
                {
                    return self.act(crate::keys::Action::ApprovalQueue);
                }
                // 2. Bottom contextual hint pills.
                if y == p.bottom_bar.y {
                    let (_, hits) = bottom_bar_line(self);
                    if let Some((_, _, act)) = hits.into_iter().find(|(s, e, _)| x >= *s && x < *e)
                    {
                        return self.act(act);
                    }
                    return Vec::new();
                }
                // 3. Compact <120 top tab strip 0..N.
                if let Some(strip) = p.tab_strip
                    && y == strip.y
                {
                    let (_, tabs) = compact_tab_strip(self);
                    if let Some((_, _, id)) = tabs.into_iter().find(|(s, e, _)| x >= *s && x < *e) {
                        return self.click_fleet_session(id);
                    }
                    return Vec::new();
                }
                // 4. Drag handle on sidebar left divider.
                if let Some(dock) = p.dock
                    && (x == dock.x || x == dock.x.saturating_sub(1))
                    && y >= dock.y
                    && y < dock.y + dock.height
                {
                    self.dragging_dock_border = true;
                    return Vec::new();
                }
                // 5. Unified FLEET sidebar rows 0..N & IDLE fold toggle.
                if let Some(dock) = p.dock
                    && x > dock.x
                    && x < dock.x + dock.width
                    && y >= dock.y
                    && y < dock.y + dock.height
                {
                    let (fleet_rect, _) = dock_sections(dock);
                    let fleet_inner = pane_inner(fleet_rect);
                    if y >= fleet_inner.y && y < fleet_inner.y + fleet_inner.height {
                        let rel_row = (y - fleet_inner.y) as usize;
                        if let Some(hit) = fleet_hit_at(
                            self,
                            0,
                            fleet_inner.height as usize,
                            fleet_inner.width as usize,
                            rel_row,
                        ) {
                            match hit {
                                FleetHit::IdleToggle => {
                                    return self.act(crate::keys::Action::ToggleIdleBucket);
                                }
                                FleetHit::Session(id) => {
                                    return self.click_fleet_session(id);
                                }
                            }
                        }
                    }
                    return Vec::new();
                }
                // 6. Focused pane bottom border [Take Control] / [Release] button.
                let focus_idx = if matches!(
                    self.layout.kind,
                    LayoutKind::DualVertical | LayoutKind::DualHorizontal
                ) {
                    self.focused_slot.min(p.panes.len().saturating_sub(1))
                } else {
                    0
                };
                if let Some(outer) = p.panes.get(focus_idx).copied()
                    && y == outer.y + outer.height.saturating_sub(1)
                    && let Some((btn_start, btn_end)) =
                        crate::summary::pane_control_hit(self, self.target_info(), outer, true)
                    && x >= btn_start
                    && x < btn_end
                {
                    return if self.phase == Phase::Controlled {
                        self.act(crate::keys::Action::Release)
                    } else {
                        self.act(crate::keys::Action::Control)
                    };
                }
                // 7. Inside Copy Mode inner pane (never borders).
                if self.panel == Panel::CopyMode
                    && let Some(outer) = p.panes.get(focus_idx).copied()
                {
                    let inner = pane_inner(outer);
                    if x >= inner.x
                        && x < inner.x + inner.width
                        && y >= inner.y
                        && y < inner.y + inner.height
                        && let Some(cm) = self.copy_mode.as_mut()
                    {
                        cm.click_row((y - inner.y) as usize, (x - inner.x) as usize);
                        return Vec::new();
                    }
                }
                // 8. Dual-pane click-to-focus or inner-pane border-clean drag selection.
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
                if self.panel == Panel::Native
                    && self.layout.kind != LayoutKind::Wall
                    && let Some(outer) = p.panes.get(focus_idx).copied()
                {
                    let inner = pane_inner(outer);
                    if x >= inner.x
                        && x < inner.x + inner.width
                        && y >= inner.y
                        && y < inner.y + inner.height
                    {
                        let pos = ((y - inner.y) as usize, (x - inner.x) as usize);
                        self.pane_drag = Some((pos, pos));
                    }
                }
                Vec::new()
            }
            MouseEventKind::Drag(MouseButton::Left) => {
                if self.dragging_dock_border {
                    let target_w = self.cols.saturating_sub(m.column);
                    self.layout.dock_cols = Some(target_w.clamp(MIN_DOCK_COLS, MAX_DOCK_COLS));
                    return self.resized();
                }
                let Ok(p) = plan_with(self.cols, self.rows, self.layout) else {
                    return Vec::new();
                };
                let focus_idx = if matches!(
                    self.layout.kind,
                    LayoutKind::DualVertical | LayoutKind::DualHorizontal
                ) {
                    self.focused_slot.min(p.panes.len().saturating_sub(1))
                } else {
                    0
                };
                let Some(outer) = p.panes.get(focus_idx).copied() else {
                    return Vec::new();
                };
                let inner = pane_inner(outer);
                let rel_y = m
                    .row
                    .saturating_sub(inner.y)
                    .min(inner.height.saturating_sub(1)) as usize;
                let rel_x = m
                    .column
                    .saturating_sub(inner.x)
                    .min(inner.width.saturating_sub(1)) as usize;
                if self.panel == Panel::CopyMode
                    && let Some(cm) = self.copy_mode.as_mut()
                {
                    cm.drag_to(rel_y, rel_x);
                } else if let Some((start, _)) = self.pane_drag {
                    self.pane_drag = Some((start, (rel_y, rel_x)));
                }
                Vec::new()
            }
            MouseEventKind::Up(MouseButton::Left) => {
                self.dragging_dock_border = false;
                if self.panel == Panel::CopyMode
                    && let Some(cm) = self.copy_mode.as_mut()
                    && let Some(text) = cm.finish_drag_copy()
                {
                    return vec![Effect::CopyClipboard(text)];
                }
                if let Some((start, end)) = self.pane_drag.take()
                    && start != end
                    && let Some(p) = self.parser.as_ref()
                {
                    let text = extract_screen_selection(p.screen(), start, end);
                    if !text.is_empty() {
                        self.set_notice(format!(
                            "Copied {} chars via OSC 52",
                            text.chars().count()
                        ));
                        return vec![Effect::CopyClipboard(text)];
                    }
                }
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    pub(crate) fn click_fleet_session(&mut self, id: String) -> Vec<Effect> {
        let now = Instant::now();
        let double = self.last_fleet_click.as_ref().is_some_and(|(prev, ts)| {
            prev == &id && now.duration_since(*ts) <= DOUBLE_CLICK_WINDOW
        });
        self.last_fleet_click = Some((id.clone(), now));
        self.panel = Panel::Native;
        if double {
            let busy_name = self
                .sessions
                .iter()
                .find(|s| s.id == id && matches!(s.status.as_str(), "busy" | "working"))
                .map(|s| s.name.clone());
            if let Some(name) = busy_name {
                let effects = self.observe_session(id);
                self.failure = None;
                self.set_notice(format!(
                    "{} is mid-turn; staying in OBSERVE",
                    crate::summary::safe(&name)
                ));
                return effects;
            }
            return self.focus_and_control(id);
        }
        self.observe_session(id)
    }

    pub(crate) fn observe_session(&mut self, id: String) -> Vec<Effect> {
        if self.target.as_ref() != Some(&id) {
            self.failure = None;
            self.clear_notice();
        }
        if self.phase != Phase::ReadOnly {
            self.pending_focus_control = None;
            if matches!(self.phase, Phase::Controlled | Phase::Connecting) {
                // Step back to observe first on any lease-held session.
                return self.begin_release(None);
            }
        }
        let is_main = self.main().is_some_and(|m| m.id == id);
        if is_main {
            return self.act(crate::keys::Action::Main);
        }
        if matches!(
            self.layout.kind,
            LayoutKind::DualVertical | LayoutKind::DualHorizontal
        ) {
            self.dual_worker = Some(id.clone());
            self.focused_slot = 1;
        }
        let mut effects = self.retarget(Some(id));
        effects.extend(self.sync_extra_slots());
        effects
    }

    pub(crate) fn push_ticker(&mut self, msg: String) {
        if self.last_ticker_raw.as_deref() == Some(msg.as_str()) {
            return;
        }
        self.last_ticker_raw = Some(msg.clone());
        let stamped = format!("{} {msg}", current_hhmm());
        if self.event_ticker.len() >= 32 {
            self.event_ticker.pop_front();
        }
        self.event_ticker.push_back(stamped);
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
            KeyCode::Char('s') => {
                self.sysmon_sort = self.sysmon_sort.next();
                self.sysmon_selected = 0;
            }
            KeyCode::Up | KeyCode::Char('k') => {
                self.sysmon_selected = self.sysmon_selected.saturating_sub(1);
            }
            KeyCode::Down | KeyCode::Char('j') if count > 0 => {
                self.sysmon_selected = (self.sysmon_selected + 1).min(count - 1);
            }
            KeyCode::Enter => {
                let id = self.sysmon.as_ref().and_then(|snap| {
                    let rows = sorted_agents(snap, &self.sessions, self.sysmon_sort);
                    rows.get(self.sysmon_selected).map(|a| a.id.clone())
                });
                if let Some(id) = id {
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

fn split_git_entry(raw: &str) -> (Option<String>, Option<String>) {
    if let Some((branch, pill)) = raw.split_once('|') {
        (
            (!branch.is_empty()).then(|| branch.to_string()),
            (!pill.is_empty()).then(|| pill.to_string()),
        )
    } else {
        (None, (!raw.is_empty()).then(|| raw.to_string()))
    }
}

pub(crate) fn extract_screen_selection(
    screen: &vt100::Screen,
    a: (usize, usize),
    b: (usize, usize),
) -> String {
    let ((r0, c0), (r1, c1)) = if a <= b { (a, b) } else { (b, a) };
    let (srows, scols) = screen.size();
    let max_r = r1.min(srows.get().saturating_sub(1) as usize);
    let mut out = Vec::new();
    for r in r0..=max_r {
        let col_start = if r == r0 { c0 } else { 0 };
        let col_end = if r == max_r {
            c1.min(scols.get().saturating_sub(1) as usize)
        } else {
            scols.get().saturating_sub(1) as usize
        };
        if col_start > col_end {
            out.push(String::new());
            continue;
        }
        let mut line = String::new();
        for c in col_start..=col_end {
            if let Some(cell) = screen.cell(r as u16, c as u16)
                && !cell.is_wide_continuation()
            {
                if cell.has_contents() {
                    line.push_str(cell.contents());
                } else {
                    line.push(' ');
                }
            }
        }
        out.push(line.trim_end().to_string());
    }
    out.join("\n")
}

fn current_hhmm() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    #[cfg(unix)]
    {
        let t = secs as libc::time_t;
        let mut tm = std::mem::MaybeUninit::<libc::tm>::zeroed();
        // SAFETY: localtime_r initializes tm from valid pointers t and tm.as_mut_ptr().
        let ok = unsafe { !libc::localtime_r(&t, tm.as_mut_ptr()).is_null() };
        if ok {
            // SAFETY: localtime_r returned non-null, so tm is initialized.
            let tm = unsafe { tm.assume_init() };
            return format!("{:02}:{:02}", tm.tm_hour, tm.tm_min);
        }
    }
    let day = secs % 86_400;
    format!("{:02}:{:02}", day / 3_600, (day % 3_600) / 60)
}

const WRITER_LOST: &str =
    "The writable attach closed; control is being given back. No input is replayed.";
