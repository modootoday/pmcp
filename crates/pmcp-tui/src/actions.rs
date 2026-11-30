use crate::approval::pending_dialogs;
use crate::events::{Effect, Failure, Panel, Phase};
use crate::keys::{Action, ResizeDir};
use crate::layout::{LayoutKind, MAX_DOCK_COLS, MAX_SPLIT_PCT, MIN_DOCK_COLS, MIN_SPLIT_PCT};
use crate::modals::{LifecycleModal, PaletteModal, SwapModal};
use crate::spawn_wizard::SpawnWizard;
use crate::state::App;

// Leaving the controlled session (another target, a panel, detach) gives control back first, as
// the tmux workspace did; the action then runs once the release is confirmed.
impl App {
    pub(crate) fn act(&mut self, action: Action) -> Vec<Effect> {
        if self.panel == Panel::Help && action != Action::Help {
            self.panel = Panel::Native;
        }
        match action {
            Action::Help => {
                self.panel = match self.panel {
                    Panel::Help => Panel::Native,
                    _ => Panel::Help,
                };
                Vec::new()
            }
            Action::Dismiss => {
                self.failure = None;
                self.clear_notice();
                Vec::new()
            }
            Action::Palette => {
                if self.panel == Panel::Palette {
                    self.palette = None;
                    self.panel = Panel::Native;
                } else {
                    self.palette = Some(PaletteModal::open());
                    self.panel = Panel::Palette;
                }
                Vec::new()
            }
            Action::SwapModal => {
                let Some(info) = self.target_info().cloned() else {
                    return self.fail("swap", "target_unavailable", "No session is shown.");
                };
                self.swap_modal = Some(SwapModal::open(&info));
                self.panel = Panel::SwapModal;
                Vec::new()
            }
            Action::WorkerMenu | Action::SpawnModal => {
                self.spawn_modal = Some(SpawnWizard::open(
                    self.spawn_presets.clone(),
                    self.project_root.clone(),
                    self.shell.clone(),
                    self.host_labels.clone(),
                ));
                self.panel = Panel::SpawnModal;
                Vec::new()
            }
            Action::LifecycleMenu => {
                let Some(info) = self.target_info().cloned() else {
                    return self.fail("lifecycle", "target_unavailable", "No session is shown.");
                };
                self.lifecycle_modal = Some(LifecycleModal::open(&info));
                self.panel = Panel::LifecycleMenu;
                Vec::new()
            }
            Action::ToggleLock => {
                self.keys.locked = !self.keys.locked;
                Vec::new()
            }
            Action::ToggleActiveOnly => {
                self.dock_active_only = !self.dock_active_only;
                self.dock_scroll = 0;
                Vec::new()
            }
            Action::Management => {
                self.panel = match self.panel {
                    Panel::Management => Panel::Native,
                    _ => Panel::Management,
                };
                Vec::new()
            }
            Action::ApprovalQueue => {
                self.panel = match self.panel {
                    Panel::ApprovalQueue => Panel::Native,
                    _ => {
                        self.approval_selected = 0;
                        Panel::ApprovalQueue
                    }
                };
                Vec::new()
            }
            Action::SplitVertical => self.toggle_layout(LayoutKind::DualVertical),
            Action::SplitHorizontal => self.toggle_layout(LayoutKind::DualHorizontal),
            Action::ToggleZoom => self.toggle_layout(LayoutKind::Zoom),
            Action::ToggleWall => match self.phase {
                Phase::Controlled | Phase::Connecting => {
                    self.begin_release(Some(Action::ToggleWall))
                }
                Phase::Acquiring | Phase::Releasing => self.fail(
                    "key",
                    "control_in_progress",
                    "Wait for the control change to finish.",
                ),
                _ => self.toggle_layout(LayoutKind::Wall),
            },
            Action::Resize(dir) => self.resize_layout(dir),
            Action::FitWidth => self.fit_current_width(),
            Action::CopyMode => {
                if self.panel == Panel::CopyMode {
                    self.copy_mode = None;
                    self.panel = Panel::Native;
                } else {
                    self.enter_copy_mode();
                }
                Vec::new()
            }
            Action::ToggleMouse => {
                self.mouse_enabled = !self.mouse_enabled;
                vec![Effect::SetMouse(self.mouse_enabled)]
            }
            Action::GitDiff => {
                if self.panel == Panel::GitDiff {
                    self.panel = Panel::Native;
                    return Vec::new();
                }
                let Some(info) = self.target_info().cloned() else {
                    return self.fail("diff", "target_unavailable", "No session is shown.");
                };
                let Some(cwd) = info.cwd.filter(|c| !c.is_empty()) else {
                    return self.fail(
                        "diff",
                        "cwd_unavailable",
                        "No working directory recorded for this session.",
                    );
                };
                vec![Effect::ReadGitDiff { id: info.id, cwd }]
            }
            Action::SystemMonitor => {
                self.panel = if self.panel == Panel::SystemMonitor {
                    Panel::Native
                } else {
                    self.sysmon_selected = 0;
                    Panel::SystemMonitor
                };
                Vec::new()
            }
            Action::ToggleIdleBucket => {
                self.dock_idle_collapsed = !self.dock_idle_collapsed;
                Vec::new()
            }
            Action::CycleGroupBy => {
                self.group_by = self.group_by.next();
                self.set_notice(format!("Dock group: {}", self.group_by.label()));
                Vec::new()
            }
            Action::CycleTheme => {
                self.theme = self.theme.next();
                self.set_notice(format!("Theme: {}", self.theme.label()));
                Vec::new()
            }
            Action::Control => self.acquire(),
            Action::Release => self.begin_release(None),
            leaving => match self.phase {
                Phase::Controlled | Phase::Connecting => self.begin_release(Some(leaving)),
                Phase::Acquiring | Phase::Releasing => self.fail(
                    "key",
                    "control_in_progress",
                    "Wait for the control change to finish.",
                ),
                Phase::Uncertain if leaving != Action::Detach => {
                    self.fail("key", "control_unknown", UNKNOWN)
                }
                _ => self.run(leaving),
            },
        }
    }

    fn toggle_layout(&mut self, kind: LayoutKind) -> Vec<Effect> {
        self.panel = Panel::Native;
        if self.layout.kind == kind {
            self.layout.kind = LayoutKind::Single;
            self.focused_slot = 0;
        } else {
            self.layout.kind = kind;
            if matches!(kind, LayoutKind::DualVertical | LayoutKind::DualHorizontal) {
                let on_worker = self.target_info().is_some_and(|s| !s.main);
                if on_worker {
                    self.dual_worker = self.target.clone();
                    self.focused_slot = 1;
                } else {
                    self.focused_slot = 0;
                }
            } else {
                self.focused_slot = 0;
            }
        }
        let mut effects = self.sync_extra_slots();
        effects.extend(self.resized());
        effects
    }

    fn resize_layout(&mut self, dir: ResizeDir) -> Vec<Effect> {
        match self.layout.kind {
            LayoutKind::DualVertical => {
                let delta: i16 = match dir {
                    ResizeDir::Left => -5,
                    ResizeDir::Right => 5,
                    _ => 0,
                };
                if delta != 0 {
                    self.layout.split_pct = (self.layout.split_pct as i16 + delta)
                        .clamp(MIN_SPLIT_PCT as i16, MAX_SPLIT_PCT as i16)
                        as u16;
                }
            }
            LayoutKind::DualHorizontal => {
                let delta: i16 = match dir {
                    ResizeDir::Up => -5,
                    ResizeDir::Down => 5,
                    _ => 0,
                };
                if delta != 0 {
                    self.layout.split_pct = (self.layout.split_pct as i16 + delta)
                        .clamp(MIN_SPLIT_PCT as i16, MAX_SPLIT_PCT as i16)
                        as u16;
                }
            }
            _ => {
                let cur = self
                    .layout
                    .dock_cols
                    .unwrap_or((self.cols / 4).clamp(28, 40));
                let delta: i16 = match dir {
                    ResizeDir::Left => 2,
                    ResizeDir::Right => -2,
                    _ => 0,
                };
                if delta != 0 {
                    self.layout.dock_cols = Some(
                        (cur as i16 + delta).clamp(MIN_DOCK_COLS as i16, MAX_DOCK_COLS as i16)
                            as u16,
                    );
                }
            }
        }
        self.resized()
    }

    pub(crate) fn run(&mut self, action: Action) -> Vec<Effect> {
        match action {
            Action::Main => {
                self.panel = Panel::Native;
                self.focused_slot = 0;
                let main = self.main().map(|m| m.id.clone());
                let mut effects = self.retarget(main);
                effects.extend(self.sync_extra_slots());
                if self.auto_control_main
                    && self.phase == Phase::ReadOnly
                    && self
                        .target_info()
                        .is_some_and(|s| s.main && s.alive && s.status != "busy")
                {
                    effects.extend(self.acquire());
                }
                effects
            }
            Action::Observe(index) => {
                self.panel = Panel::Native;
                let workers = self.workers();
                let current = workers
                    .iter()
                    .position(|w| Some(&w.id) == self.target.as_ref());
                let next = current.map_or(0, |i| (i + 1) % workers.len().max(1));
                let pick = match index {
                    Some(n) => workers.get(n.wrapping_sub(1)),
                    None => workers.get(next),
                };
                match pick.map(|w| w.id.clone()) {
                    Some(id) => {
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
                    None => self.fail("observe", "worker_unavailable", "No worker at that number."),
                }
            }
            Action::JumpDialog => {
                self.panel = Panel::Native;
                let dialogs = pending_dialogs(self);
                if dialogs.is_empty() {
                    return self.fail(
                        "dialog",
                        "no_pending_dialog",
                        "No session has a pending dialog.",
                    );
                }
                let current = dialogs
                    .iter()
                    .position(|s| Some(&s.id) == self.target.as_ref());
                let next = current.map_or(0, |i| (i + 1) % dialogs.len());
                let id = dialogs[next].id.clone();
                if matches!(
                    self.layout.kind,
                    LayoutKind::DualVertical | LayoutKind::DualHorizontal
                ) {
                    if dialogs[next].main {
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
            Action::FocusNextPane => {
                if !matches!(
                    self.layout.kind,
                    LayoutKind::DualVertical | LayoutKind::DualHorizontal
                ) {
                    return Vec::new();
                }
                let next_slot = if self.focused_slot == 0 { 1 } else { 0 };
                let next_id = if next_slot == 0 {
                    self.main().map(|m| m.id.clone())
                } else {
                    self.dual_worker.clone().or_else(|| {
                        self.workers()
                            .into_iter()
                            .find(|w| w.alive)
                            .map(|w| w.id.clone())
                    })
                };
                let Some(id) = next_id else {
                    return Vec::new();
                };
                self.focused_slot = next_slot;
                let mut effects = self.retarget(Some(id));
                effects.extend(self.sync_extra_slots());
                effects
            }
            Action::DockStep(delta) => {
                self.panel = Panel::Native;
                let fleet = self.fleet_order();
                if fleet.is_empty() {
                    return Vec::new();
                }
                let cur = fleet
                    .iter()
                    .position(|s| Some(&s.id) == self.target.as_ref());
                let next = match cur {
                    Some(i) => (i as isize + delta).clamp(0, (fleet.len() - 1) as isize) as usize,
                    None => {
                        if delta < 0 {
                            fleet.len() - 1
                        } else {
                            0
                        }
                    }
                };
                let picked = fleet[next];
                let id = picked.id.clone();
                let is_main = picked.main;
                if matches!(
                    self.layout.kind,
                    LayoutKind::DualVertical | LayoutKind::DualHorizontal
                ) {
                    if is_main {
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
            Action::LastWorker => {
                let Some(id) = self
                    .last_worker
                    .clone()
                    .filter(|id| self.sessions.iter().any(|s| &s.id == id && s.alive))
                else {
                    return self.fail(
                        "observe",
                        "no_last_worker",
                        "No previous desk to toggle to.",
                    );
                };
                let restore_scroll = self.last_dock_scroll;
                self.panel = Panel::Native;
                let is_main = self.main().is_some_and(|m| m.id == id);
                if matches!(
                    self.layout.kind,
                    LayoutKind::DualVertical | LayoutKind::DualHorizontal
                ) {
                    if is_main {
                        self.focused_slot = 0;
                    } else {
                        self.dual_worker = Some(id.clone());
                        self.focused_slot = 1;
                    }
                }
                let mut effects = self.retarget(Some(id));
                if let Some(sc) = restore_scroll {
                    self.dock_scroll = sc;
                }
                effects.extend(self.sync_extra_slots());
                effects
            }
            Action::ToggleWall => self.toggle_layout(LayoutKind::Wall),
            Action::History => match self.target.clone() {
                Some(id) => vec![Effect::ReadHistory { id }],
                None => self.fail("history", "target_unavailable", "No session is shown."),
            },
            Action::Mailbox => match self.mailbox_configured {
                true => vec![Effect::ReadMailbox],
                false => self.fail("mailbox", "mailbox_not_configured", NO_MAILBOX),
            },
            Action::Detach => vec![Effect::Quit],
            _ => Vec::new(),
        }
    }

    pub(crate) fn fail(&mut self, action: &str, code: &str, hint: &str) -> Vec<Effect> {
        self.failure = Some(Failure::new(action, code, hint));
        Vec::new()
    }
}

const NO_MAILBOX: &str =
    "Start pmcp-tui with --mailbox-config and --actor-file to observe inbox metadata.";
const UNKNOWN: &str =
    "Control state is unknown. Ctrl-g r retries the release; inspect before typing.";
