use crossterm::event::{
    self, DisableBracketedPaste, DisableMouseCapture, EnableBracketedPaste, EnableMouseCapture,
    Event as Term,
};
use pmcp_tui::draw::draw;
use pmcp_tui::exec::{Exec, Mailbox};
use pmcp_tui::host::PtyHost;
use pmcp_tui::keys::KeymapPreset;
use pmcp_tui::state::{App, Event, Failure};
use serde_json::json;
use std::collections::BTreeMap;
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

const USAGE: &str =
    "usage: pmcp-tui [--socket <path>] [--host <name>] [--label k=v]... [--main <id|name>]
                [--keymap default|tmux] [--prefix <char>] [--auto-control-main|--no-auto-control-main]
                [--fit-width] [--mouse|--no-mouse] [--notify] [--mailbox-config <pmcp.toml> --actor-file <file>]
Shows the sessions a pmcp-pty host runs: main on the left, workers in the dock. --host keeps
the sessions of one approved [host] (label pmcp.host). The socket defaults to pmcp-pty's own
(PMCP_PTY_SOCKET, the runtime dir, on macOS a private TMPDIR dir). Ctrl-g c takes control, Ctrl-g r
gives it back, Ctrl-g [ enters copy/search mode, Ctrl-g R fits session width, Ctrl-g M toggles mouse,
Ctrl-g a / Alt+a opens the approval queue, Ctrl-g ? lists the keys, Ctrl-g d leaves with every session running.
The mailbox panel runs pmcp (PMCP_BIN, else pmcp on PATH) with an observer actor.";

// How often the session list is read again; the shown session itself streams.
const REFRESH: Duration = Duration::from_millis(1500);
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
    mouse: bool,
    notify: bool,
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
    let mut auto_control_main = true;
    let mut fit_width = false;
    let mut mouse = true;
    let mut notify = false;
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
            "--auto-control-main" => auto_control_main = true,
            "--no-auto-control-main" => auto_control_main = false,
            "--fit-width" => fit_width = true,
            "--mouse" => mouse = true,
            "--no-mouse" => mouse = false,
            "--notify" => notify = true,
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
        notify,
    })
}

fn spawn_inputs(tx: mpsc::Sender<Event>, host: Arc<PtyHost>) {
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
    std::thread::spawn(move || {
        loop {
            let e = match host.sessions() {
                Ok(list) => Event::Sessions(list),
                Err(why) => Event::Failed(Failure::new("list", "host_unreachable", why)),
            };
            if tx.send(e).is_err() {
                return;
            }
            std::thread::sleep(REFRESH);
        }
    });
}

fn run(args: Args) -> Result<(), String> {
    let host = Arc::new(args.host);
    let (tx, rx) = mpsc::channel::<Event>();
    spawn_inputs(tx.clone(), host.clone());
    let mut terminal = ratatui::init();
    let _ = crossterm::execute!(std::io::stdout(), EnableBracketedPaste);
    if args.mouse {
        let _ = crossterm::execute!(std::io::stdout(), EnableMouseCapture);
    }
    let size = terminal.size().map_err(|e| e.to_string())?;
    let mut app = App::new(size.width, size.height);
    app.configure_keys(args.keymap, args.prefix);
    app.auto_control_main = args.auto_control_main;
    app.fit_width = args.fit_width;
    app.mouse_enabled = args.mouse;
    app.notify_on_dialog = args.notify;
    app.mailbox_configured = args.mailbox.is_some();
    let mut exec = Exec::new(host.clone(), tx, args.mailbox.map(Arc::new));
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
