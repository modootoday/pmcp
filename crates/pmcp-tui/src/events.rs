use crossterm::event::{KeyEvent, MouseEvent};
use std::collections::HashMap;

// What flows into the state machine and what it asks for in return.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SessionInfo {
    pub id: String,
    pub name: String,
    pub runtime: String,
    pub status: String,
    pub alive: bool,
    pub cols: u16,
    pub rows: u16,
    pub main: bool,
    pub screen_hash: String,
    pub dialog_kind: Option<String>,
    pub dialog_lines: Vec<String>,
    pub state_since: u64,
    pub cwd: Option<String>,
    pub pid: Option<u32>,
    pub idle_ms: u64,
    pub last_activity: Option<String>,
    pub group: Option<String>,
    pub role: Option<String>,
    pub git_branch: Option<String>,
    pub git_pill: Option<String>,
    pub humans: Option<usize>,
    pub viewers: Option<usize>,
    pub state_source: Option<String>,
    pub active_tool: Option<String>,
    pub waiting_reason: Option<String>,
}

// The tmux workspace's control phases; only Controlled lets keys reach the session.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    ReadOnly,
    Acquiring,
    Connecting,
    Controlled,
    Releasing,
    Uncertain,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Panel {
    Native,
    Management,
    Help,
    History,
    Mailbox,
    ApprovalQueue,
    CopyMode,
    Palette,
    SwapModal,
    SpawnModal,
    LifecycleMenu,
    GitDiff,
    SystemMonitor,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Failure {
    pub action: String,
    pub code: String,
    pub hint: String,
}

impl Failure {
    pub fn new(action: &str, code: &str, hint: impl Into<String>) -> Failure {
        Failure {
            action: action.into(),
            code: code.into(),
            hint: hint.into(),
        }
    }
}

pub enum Event {
    Key(KeyEvent),
    Mouse(MouseEvent),
    Paste(String),
    Sessions(Vec<SessionInfo>),
    Output {
        serial: u64,
        bytes: Vec<u8>,
    },
    Closed {
        serial: u64,
    },
    Resize {
        cols: u16,
        rows: u16,
    },
    Failed(Failure),
    // Control: the lease is held, the writable attach is up, the lease is given back.
    Leased {
        token: String,
    },
    Writable {
        serial: u64,
    },
    Released,
    // Acquire, attach or renew went wrong; Released afterwards when nothing is left held.
    ControlFailed(Failure),
    ReleaseFailed(Failure),
    History {
        id: String,
        text: String,
    },
    Mailbox(Option<Vec<String>>),
    QuickAnswerDone {
        id: String,
    },
    QuickAnswerStale {
        id: String,
    },
    OpNotice(String),
    Spawned {
        id: String,
        notice: String,
        show: bool,
    },
    GitDiff {
        id: String,
        lines: Vec<String>,
    },
    GitPills(HashMap<String, String>),
    SystemStats(crate::sysmon::SystemSnapshot),
}

#[derive(Debug, PartialEq, Eq)]
pub enum Effect {
    Attach {
        id: String,
        serial: u64,
        read_only: bool,
        // Sized to the pane and carrying the lease token for a writable attach only.
        size: Option<(u16, u16)>,
        lease: Option<String>,
    },
    Detach {
        serial: u64,
    },
    Acquire {
        id: String,
    },
    Renew {
        id: String,
        token: String,
    },
    Release {
        id: String,
        token: String,
    },
    Input {
        serial: u64,
        bytes: Vec<u8>,
    },
    ResizePty {
        id: String,
        cols: u16,
        rows: u16,
    },
    ReadHistory {
        id: String,
    },
    ReadMailbox,
    AckMail {
        id: String,
    },
    ReplyMail {
        id: String,
        text: String,
    },
    SpawnDesk {
        plan: crate::provision::LaunchPlan,
        show: bool,
    },
    SwapProvider {
        id: String,
        name: String,
        target_runtime: String,
        archive: String,
        model: Option<String>,
    },
    Lifecycle {
        id: String,
        op: String,
    },
    ReadGitDiff {
        id: String,
        cwd: String,
    },
    QuickAnswer {
        id: String,
        expected_hash: String,
        bytes: Vec<u8>,
    },
    CopyClipboard(String),
    SetMouse(bool),
    Bell,
    Quit,
}
