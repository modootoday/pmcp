use crossterm::event::{
    self, DisableBracketedPaste, DisableMouseCapture, EnableBracketedPaste, EnableMouseCapture,
    Event as Term, KeyboardEnhancementFlags, PopKeyboardEnhancementFlags,
    PushKeyboardEnhancementFlags,
};
use pmcp_tui::draw::draw;
use pmcp_tui::exec::{Exec, Mailbox};
use pmcp_tui::host::{PtyHost, git_pills};
use pmcp_tui::keys::KeymapPreset;
use pmcp_tui::persist::{self, SavedPrefs};
use pmcp_tui::state::{App, Event, Failure};
use pmcp_tui::sysmon;
use pmcp_tui::theme::{GroupBy, ThemeKind};
use serde_json::json;
use std::collections::BTreeMap;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

const USAGE: &str =
    "usage: pmcp-tui [--socket <path>] [--host <name>] [--label k=v]... [--main <id|name>]
                [--keymap default|tmux] [--prefix <char>] [--control|--auto-control-main|--no-auto-control-main]
                [--fit-width] [--mouse|--no-mouse] [--theme dark|light|high-contrast|ansi16]
                [--group-by status|team|runtime] [--ascii-borders] [--reduce-motion]
                [--kitty-keys] [--notify] [--mailbox-config <pmcp.toml> --actor-file <file>]
                [--project-root <dir>] [--spawn-presets <file.json>]
Shows the sessions a pmcp-pty host runs: main framed with Fleet sidebar on the right. --host keeps
the sessions of one approved [host] (label pmcp.host). Prefers pmcp.role=orchestrator as slot 0 MAIN.
Ctrl-g c takes control, Ctrl-g r gives it back, Ctrl-g [ copy mode, Ctrl-g D diff, F2 sysmon, Ctrl-g d leaves.";

// How often the session list is read again; the shown session itself streams.
const REFRESH: Duration = Duration::from_millis(1500);
const SYSMON_REFRESH: Duration = Duration::from_millis(2000);
const GIT_REFRESH: Duration = Duration::from_millis(10000);
// Cap per-frame output draining so streaming bursts never starve drawing or keystrokes.
const MAX_OUTPUT_PER_FRAME: usize = 32;
const MAX_FRAME_DRAIN: Duration = Duration::from_millis(12);

struct Args {
    host: PtyHost,
    mailbox: Option<Mailbox>,
    keymap: KeymapPreset,
    prefix: char,
    auto_control_main: bool,
    fit_width: bool,
    mouse: Option<bool>,
    theme: Option<ThemeKind>,
    group_by: Option<GroupBy>,
    ascii_borders: Option<bool>,
    reduce_motion: Option<bool>,
    kitty_keys: bool,
    notify: bool,
    project_root: Option<PathBuf>,
    spawn_presets: Vec<pmcp_tui::spawn_wizard::Preset>,
}

fn parse() -> Result<Args, String> {
    let mut args = std::env::args().skip(1);
    let mut socket = pmcp_pty::paths::default_socket();
    let (mut labels, mut main) = (BTreeMap::new(), None);
    let (mut config, mut actor) = (None, None);
    let mut keymap = KeymapPreset::Default;
    let mut prefix = std::env::var("PMCP_TUI_PREFIX")
        .ok()
        .and_then(|s| s.chars().next())
        .unwrap_or('g');
    let mut auto_control_main = false;
    let mut fit_width = false;
    let mut mouse = None;
    let mut theme = None;
    let mut group_by = None;
    let mut ascii_borders = None;
    let mut reduce_motion = None;
    let mut kitty_keys = false;
    let mut notify = false;
    let mut project_root = None;
    let mut spawn_presets = Vec::new();
    while let Some(flag) = args.next() {
        let mut value = || args.next().ok_or(format!("{flag} needs a value\n{USAGE}"));
        match flag.as_str() {
            "--socket" => socket = Some(PathBuf::from(value()?)),
            "--host" => {
                labels.insert("pmcp.host".to_string(), value()?);
            }
            "--label" => {
                let pair = value()?;
                let (k, v) = pair
                    .split_once('=')
                    .ok_or(format!("--label needs k=v\n{USAGE}"))?;
                labels.insert(k.to_string(), v.to_string());
            }
            "--main" => main = Some(value()?),
            "--keymap" => {
                keymap = match value()?.as_str() {
                    "default" => KeymapPreset::Default,
                    "tmux" => KeymapPreset::Tmux,
                    other => return Err(format!("unknown keymap {other}\n{USAGE}")),
                };
            }
            "--prefix" => {
                let raw = value()?;
                let mut chars = raw.chars();
                let ch = chars
                    .next()
                    .filter(|_| chars.next().is_none())
                    .ok_or(format!("--prefix needs one ASCII character\n{USAGE}"))?;
                prefix = ch;
            }
            "--control" | "--auto-control-main" => auto_control_main = true,
            "--no-auto-control-main" => auto_control_main = false,
            "--fit-width" => fit_width = true,
            "--mouse" => mouse = Some(true),
            "--no-mouse" => mouse = Some(false),
            "--theme" => theme = Some(ThemeKind::parse(&value()?)?),
            "--group-by" => group_by = Some(GroupBy::parse(&value()?)?),
            "--ascii-borders" => ascii_borders = Some(true),
            "--reduce-motion" => reduce_motion = Some(true),
            "--kitty-keys" => kitty_keys = true,
            "--notify" => notify = true,
            "--project-root" => project_root = Some(PathBuf::from(value()?)),
            "--spawn-presets" => {
                spawn_presets = pmcp_tui::spawn_wizard::read_presets(&PathBuf::from(value()?))?
            }
            "--mailbox-config" => config = Some(PathBuf::from(value()?)),
            "--actor-file" => actor = Some(PathBuf::from(value()?)),
            "-h" | "--help" => return Err(USAGE.into()),
            other => return Err(format!("unknown option {other}\n{USAGE}")),
        }
    }
    let socket = socket.ok_or(format!(
        "no socket: pass --socket or set XDG_RUNTIME_DIR\n{USAGE}"
    ))?;
    let pmcp = std::env::var_os("PMCP_BIN").map_or_else(|| PathBuf::from("pmcp"), PathBuf::from);
    let mailbox = match (config, actor) {
        (Some(config), Some(actor_file)) => Some(Mailbox {
            pmcp,
            config,
            actor_file,
        }),
        (None, None) => None,
        _ => {
            return Err(format!(
                "--mailbox-config and --actor-file go together\n{USAGE}"
            ));
        }
    };
    Ok(Args {
        host: PtyHost {
            socket,
            labels,
            main,
        },
        mailbox,
        keymap,
        prefix,
        auto_control_main,
        fit_width,
        mouse,
        theme,
        group_by,
        ascii_borders,
        reduce_motion,
        kitty_keys,
        notify,
        project_root,
        spawn_presets,
    })
}

fn spawn_inputs(
    tx: mpsc::Sender<Event>,
    host: Arc<PtyHost>,
    saved_main: Option<String>,
    latest_sessions: Arc<Mutex<Vec<pmcp_tui::events::SessionInfo>>>,
) {
    let keys = tx.clone();
    std::thread::spawn(move || {
        while let Ok(e) = event::read() {
            let sent = match e {
                Term::Key(k) => keys.send(Event::Key(k)),
                Term::Mouse(m) => keys.send(Event::Mouse(m)),
                Term::Paste(text) => keys.send(Event::Paste(text)),
                Term::Resize(cols, rows) => keys.send(Event::Resize { cols, rows }),
                _ => Ok(()),
            };
            if sent.is_err() {
                return;
            }
        }
    });
    let tx_list = tx.clone();
    let latest_w = latest_sessions.clone();
    std::thread::spawn(move || {
        loop {
            let e = match host.sessions_with_fallback(saved_main.as_deref()) {
                Ok(list) => {
                    *latest_w.lock().unwrap_or_else(|e| e.into_inner()) = list.clone();
                    Event::Sessions(list)
                }
                Err(why) => Event::Failed(Failure::new("list", "host_unreachable", why)),
            };
            if tx_list.send(e).is_err() {
                return;
            }
            std::thread::sleep(REFRESH);
        }
    });
    let tx_sys = tx.clone();
    let latest_s = latest_sessions.clone();
    std::thread::spawn(move || {
        loop {
            let agents: Vec<(String, String, u32)> = {
                let guard = latest_s.lock().unwrap_or_else(|e| e.into_inner());
                guard
                    .iter()
                    .filter(|s| s.alive)
                    .filter_map(|s| s.pid.map(|p| (s.id.clone(), s.name.clone(), p)))
                    .collect()
            };
            if tx_sys
                .send(Event::SystemStats(sysmon::sample(&agents)))
                .is_err()
            {
                return;
            }
            std::thread::sleep(SYSMON_REFRESH);
        }
    });
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(GIT_REFRESH);
            let snap = latest_sessions
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            if snap.is_empty() {
                continue;
            }
            if tx.send(Event::GitPills(git_pills(&snap))).is_err() {
                return;
            }
        }
    });
}

fn run(args: Args) -> Result<(), String> {
    let prefs = persist::load();
    let host = Arc::new(args.host);
    let (tx, rx) = mpsc::channel::<Event>();
    let latest = Arc::new(Mutex::new(Vec::new()));
    spawn_inputs(tx.clone(), host.clone(), prefs.main_desk.clone(), latest);
    let use_mouse = args.mouse.or(prefs.mouse_enabled).unwrap_or(true);
    let no_color = std::env::var_os("NO_COLOR").is_some_and(|v| !v.is_empty());
    let mut terminal = ratatui::init();
    let _ = crossterm::execute!(std::io::stdout(), EnableBracketedPaste);
    if use_mouse {
        let _ = crossterm::execute!(std::io::stdout(), EnableMouseCapture);
    }
    if args.kitty_keys {
        let _ = crossterm::execute!(
            std::io::stdout(),
            PushKeyboardEnhancementFlags(KeyboardEnhancementFlags::DISAMBIGUATE_ESCAPE_CODES)
        );
    }
    let size = terminal.size().map_err(|e| e.to_string())?;
    let mut app = App::new(size.width, size.height);
    app.configure_keys(args.keymap, args.prefix);
    app.auto_control_main = args.auto_control_main;
    app.fit_width = args.fit_width;
    app.mouse_enabled = use_mouse;
    app.ascii_borders = args.ascii_borders.or(prefs.ascii_borders).unwrap_or(false);
    app.reduce_motion = args.reduce_motion.or(prefs.reduce_motion).unwrap_or(false);
    app.no_color = no_color;
    app.layout.dock_cols = prefs.dock_cols;
    if let Some(pct) = prefs.split_pct {
        app.layout.split_pct = pct;
    }
    if let Some(col) = prefs.dock_idle_collapsed {
        app.dock_idle_collapsed = col;
    }
    app.theme = args
        .theme
        .or_else(|| {
            prefs
                .theme
                .as_deref()
                .and_then(|s| ThemeKind::parse(s).ok())
        })
        .unwrap_or(ThemeKind::Dark);
    app.group_by = args
        .group_by
        .or_else(|| {
            prefs
                .group_by
                .as_deref()
                .and_then(|s| GroupBy::parse(s).ok())
        })
        .unwrap_or(GroupBy::Status);
    app.notify_on_dialog = args.notify;
    let project_root = args
        .project_root
        .or_else(|| std::env::current_dir().ok())
        .unwrap_or_else(|| PathBuf::from("."));
    app.project_root = project_root.clone();
    app.spawn_presets = args.spawn_presets;
    app.host_labels = host.labels.clone();
    app.shell = std::env::var("SHELL").unwrap_or_else(|_| "sh".into());
    app.mailbox_configured = args.mailbox.is_some();
    let mut exec = Exec::new(host.clone(), tx, args.mailbox.map(Arc::new));
    exec.project_root = project_root;
    let mut carry: Option<Event> = None;
    let result = 'outer: loop {
        // DEC Mode 2026 synchronized output brackets each frame to eliminate terminal tearing.
        let mut out = std::io::stdout();
        let _ = out.write_all(b"\x1b[?2026h");
        let draw_res = if let Some(pos) = app.cursor() {
            terminal.draw(|f| {
                draw(f, &app);
                f.set_cursor_position(pos);
            })
        } else {
            terminal.draw(|f| draw(f, &app))
        };
        let _ = out.write_all(b"\x1b[?2026l");
        let _ = out.flush();
        if let Err(e) = draw_res {
            break Err(e.to_string());
        }
        let first = match carry.take() {
            Some(e) => e,
            None => match rx.recv() {
                Ok(e) => e,
                Err(_) => break Ok(()),
            },
        };
        let deadline = Instant::now() + MAX_FRAME_DRAIN;
        let mut outputs = 0usize;
        let mut next = Some(first);
        while let Some(e) = next {
            let is_output = matches!(e, Event::Output { .. });
            for effect in app.update(e) {
                if !exec.run(effect) {
                    break 'outer Ok(());
                }
            }
            if is_output {
                outputs += 1;
            }
            next = match rx.try_recv() {
                Ok(ev) => {
                    if matches!(ev, Event::Output { .. })
                        && (outputs >= MAX_OUTPUT_PER_FRAME || Instant::now() >= deadline)
                    {
                        carry = Some(ev);
                        None
                    } else {
                        Some(ev)
                    }
                }
                Err(_) => None,
            };
        }
    };
    if let Some((id, cols, rows)) = app.restore_size() {
        host.call(json!({ "op": "resize", "id": id, "cols": cols, "rows": rows }));
    }
    // Leaving while holding control gives the lease back, so no session stays leased to a view
    // that is gone; a crash leaves it to lapse with its 30 s lifetime.
    if let (Some(token), Some(id)) = (app.held_token(), app.target.clone()) {
        host.call(json!({ "op": "lease", "id": id, "current": token, "release": true }));
    }
    let saved_main = app.main().map(|m| m.name.clone()).or(prefs.main_desk);
    persist::save(&SavedPrefs {
        dock_cols: app.layout.dock_cols,
        split_pct: Some(app.layout.split_pct),
        dock_idle_collapsed: Some(app.dock_idle_collapsed),
        theme: Some(app.theme.label().into()),
        group_by: Some(app.group_by.label().into()),
        mouse_enabled: Some(app.mouse_enabled),
        main_desk: saved_main,
        ascii_borders: Some(app.ascii_borders),
        reduce_motion: Some(app.reduce_motion),
    });
    if args.kitty_keys {
        let _ = crossterm::execute!(std::io::stdout(), PopKeyboardEnhancementFlags);
    }
    let _ = crossterm::execute!(
        std::io::stdout(),
        DisableMouseCapture,
        DisableBracketedPaste
    );
    ratatui::restore();
    result
}

fn main() {
    let ready =
        pmcp_pty::platform::require("pmcp-tui").map_err(|e| e.replacen("pmcp-tui: ", "", 1));
    let code = match ready.and_then(|()| parse()).and_then(run) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("pmcp-tui: {e}");
            2
        }
    };
    std::process::exit(code);
}
