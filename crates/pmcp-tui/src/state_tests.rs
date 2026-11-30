use crate::draw::draw;
use crate::state::{App, Effect, Event, Panel, SessionInfo};
use crate::summary::{dock_styled_lines, is_stalled};
use crate::sysmon::{AgentProcStats, SystemSnapshot};
use crate::theme::{GroupBy, ThemeKind};
use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use ratatui::Terminal;
use ratatui::backend::TestBackend;

pub(crate) fn session(id: &str, main: bool, alive: bool) -> SessionInfo {
    SessionInfo {
        id: id.into(),
        name: format!("n-{id}"),
        runtime: "fake".into(),
        status: "idle".into(),
        alive,
        cols: 30,
        rows: 6,
        main,
        ..Default::default()
    }
}

pub(crate) fn keys(app: &mut App, text: &str) -> Vec<Effect> {
    let mut out = Vec::new();
    for c in text.chars() {
        let k = match c {
            '^' => KeyEvent::new(KeyCode::Char('g'), KeyModifiers::CONTROL),
            c => KeyEvent::new(KeyCode::Char(c), KeyModifiers::NONE),
        };
        out.extend(app.update(Event::Key(k)));
    }
    out
}

pub(crate) fn screen(app: &App, cols: u16, rows: u16) -> String {
    let mut t = Terminal::new(TestBackend::new(cols, rows)).unwrap();
    t.draw(|f| draw(f, app)).unwrap();
    let buf = t.backend().buffer();
    // As a terminal shows it: the cell after a wide (Hangul) character is its right half.
    let row = |y: u16| {
        let mut out = String::new();
        let mut skip = false;
        for x in 0..cols {
            let symbol = buf[(x, y)].symbol();
            if std::mem::take(&mut skip) {
                continue;
            }
            skip = symbol
                .chars()
                .any(|c| ('\u{ac00}'..='\u{d7a3}').contains(&c));
            out.push_str(symbol);
        }
        out
    };
    (0..rows).map(row).collect::<Vec<_>>().join("\n")
}

pub(crate) fn attach(id: &str, serial: u64) -> Effect {
    Effect::Attach {
        id: id.into(),
        serial,
        read_only: true,
        size: None,
        lease: None,
    }
}

#[test]
fn main_is_attached_first_and_workers_switch_with_one_attach_each() {
    let mut app = App::new(160, 48);
    let list = vec![
        session("m", true, true),
        session("w1", false, true),
        session("w2", false, true),
    ];
    assert_eq!(
        app.update(Event::Sessions(list.clone())),
        vec![attach("m", 1)]
    );
    // The same list again changes nothing.
    assert!(app.update(Event::Sessions(list)).is_empty());
    assert_eq!(
        keys(&mut app, "^2"),
        vec![Effect::Detach { serial: 1 }, attach("w2", 2)]
    );
    assert_eq!(
        keys(&mut app, "^w"),
        vec![Effect::Detach { serial: 2 }, attach("w1", 3)]
    );
    assert_eq!(
        keys(&mut app, "^m"),
        vec![Effect::Detach { serial: 3 }, attach("m", 4)]
    );
    assert!(keys(&mut app, "^9").is_empty());
    assert_eq!(app.failure.as_ref().unwrap().code, "worker_unavailable");
    keys(&mut app, "^!");
    assert!(app.failure.is_none());
    assert_eq!(keys(&mut app, "^d"), vec![Effect::Quit]);
}

#[test]
fn output_from_an_old_attach_is_dropped_and_a_dead_worker_returns_to_main() {
    let mut app = App::new(160, 48);
    app.update(Event::Sessions(vec![
        session("m", true, true),
        session("w1", false, true),
    ]));
    keys(&mut app, "^1");
    app.update(Event::Output {
        serial: 1,
        bytes: b"from main".to_vec(),
    });
    app.update(Event::Output {
        serial: 2,
        bytes: b"from worker".to_vec(),
    });
    let text = app.parser.as_ref().unwrap().screen().contents();
    assert!(
        text.contains("from worker") && !text.contains("from main"),
        "{text}"
    );
    let effects = app.update(Event::Sessions(vec![
        session("m", true, true),
        session("w1", false, false),
    ]));
    assert_eq!(effects, vec![Effect::Detach { serial: 2 }, attach("m", 3)]);
    // A closed stream is attached again on the next list while the session lives.
    app.update(Event::Closed { serial: 3 });
    let again = app.update(Event::Sessions(vec![session("m", true, true)]));
    assert_eq!(again, vec![attach("m", 4)]);
}

#[test]
fn keys_for_the_session_go_nowhere_while_read_only() {
    let mut app = App::new(160, 48);
    app.update(Event::Sessions(vec![session("m", true, true)]));
    assert!(keys(&mut app, "hello").is_empty());
    keys(&mut app, "^n");
    assert_eq!(app.panel, Panel::SpawnModal);
    app.update(Event::Key(KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE)));
    assert_eq!(app.panel, Panel::Native);
}

#[test]
fn split_compact_and_tiny_terminals_render() {
    let mut app = App::new(160, 48);
    app.update(Event::Sessions(vec![
        session("m", true, true),
        session("w1", false, true),
    ]));
    app.update(Event::Output {
        serial: 1,
        bytes: "› \u{C548}\u{B155} main".as_bytes().to_vec(),
    });
    let split = screen(&app, 160, 48);
    assert!(split.contains("› \u{C548}\u{B155} main"), "{split}");
    assert!(
        split.contains("FLEET (2)") && split.contains("n-w1"),
        "{split}"
    );
    assert!(
        split.contains("MAIN: n-m") && split.contains("OBSERVE"),
        "{split}"
    );
    assert!(split.starts_with(" pmcp cockpit"), "{split}");
    assert!(
        split.lines().last().unwrap().contains("Browse(0..1)"),
        "{split}"
    );

    let compact = screen(&app, 100, 30);
    assert!(
        compact.contains("› \u{C548}\u{B155} main")
            && compact.contains("[0:")
            && !compact.contains("FLEET (2)"),
        "{compact}"
    );
    keys(&mut app, "^g");
    assert_eq!(app.panel, Panel::Management);
    let management = screen(&app, 100, 30);
    assert!(
        management.contains("FLEET (2)") && management.contains("TARGET MAIN"),
        "{management}"
    );
    keys(&mut app, "^?");
    assert!(screen(&app, 100, 30).contains("NAVIGATION (0..N)"));

    let tiny = screen(&app, 39, 11);
    assert!(
        tiny.contains("terminal is 39x11") && tiny.contains("at least 40x12"),
        "{tiny}"
    );
}

#[test]
fn approval_queue_enforces_toctou_hash_and_high_risk_native_pane_lock() {
    let mut app = App::new(160, 48);
    let mut normal = session("w1", false, true);
    normal.status = "dialog".into();
    normal.screen_hash = "aaaa1111bbbb2222".into();
    normal.dialog_kind = Some("run-command".into());
    normal.dialog_lines = vec!["Run command: git status --short".into()];

    let mut risky = session("w2", false, true);
    risky.status = "dialog".into();
    risky.screen_hash = "cccc3333dddd4444".into();
    risky.dialog_kind = Some("run-command".into());
    risky.dialog_lines = vec!["Run command: git push origin main --tags".into()];

    app.notify_on_dialog = true;
    let init = app.update(Event::Sessions(vec![
        session("m", true, true),
        normal,
        risky,
    ]));
    assert!(init.contains(&Effect::Bell));

    // Open Centralized Approval Queue via Ctrl-g a.
    keys(&mut app, "^a");
    assert_eq!(app.panel, Panel::ApprovalQueue);
    let view = screen(&app, 160, 48);
    assert!(view.contains("APPROVAL QUEUE (2 pending)"), "{view}");
    assert!(view.contains("[NORMAL]"), "{view}");
    assert!(view.contains("[HIGH RISK]"), "{view}");

    // Normal dialog allows quick-answer guarded by screen_hash.
    let ans = app.update(Event::Key(KeyEvent::new(
        KeyCode::Char('1'),
        KeyModifiers::NONE,
    )));
    assert_eq!(
        ans,
        vec![Effect::QuickAnswer {
            id: "w1".into(),
            expected_hash: "aaaa1111bbbb2222".into(),
            bytes: b"1\r".to_vec(),
        }]
    );

    // Move down to HIGH RISK item: quick-answer is refused; Enter focuses + acquires control.
    app.update(Event::Key(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE)));
    let denied = app.update(Event::Key(KeyEvent::new(
        KeyCode::Char('1'),
        KeyModifiers::NONE,
    )));
    assert!(denied.is_empty());
    assert_eq!(
        app.failure.as_ref().map(|f| f.code.as_str()),
        Some("high_risk_native_required")
    );

    let focused = app.update(Event::Key(KeyEvent::new(
        KeyCode::Enter,
        KeyModifiers::NONE,
    )));
    assert_eq!(app.panel, Panel::Native);
    assert_eq!(app.target.as_deref(), Some("w2"));
    assert!(focused.contains(&Effect::Acquire { id: "w2".into() }));
}

#[test]
fn auto_control_main_only_controls_main_and_never_workers() {
    let mut observe_default = App::new(160, 48);
    let init_eff = observe_default.update(Event::Sessions(vec![session("m", true, true)]));
    assert!(!observe_default.auto_control_main);
    assert!(!init_eff.iter().any(|e| matches!(e, Effect::Acquire { .. })));

    let mut app = App::new(160, 48);
    app.auto_control_main = true;
    let eff = app.update(Event::Sessions(vec![
        session("m", true, true),
        session("w1", false, true),
    ]));
    assert!(eff.contains(&Effect::Acquire { id: "m".into() }));
    app.update(Event::Leased { token: "t".into() });
    app.update(Event::Writable { serial: 2 });

    // Switching to worker releases main and keeps worker OBSERVE / INPUT OFF.
    let leave = keys(&mut app, "^1");
    assert!(leave.iter().any(|e| matches!(e, Effect::Release { .. })));
    let after = app.update(Event::Released);
    assert_eq!(app.target.as_deref(), Some("w1"));
    assert_eq!(app.phase, crate::events::Phase::ReadOnly);
    assert!(!after.iter().any(|e| matches!(e, Effect::Acquire { .. })));
}

#[test]
fn dual_pane_zoom_wall_and_focus_only_resize_work() {
    let mut app = App::new(160, 48);
    app.update(Event::Sessions(vec![
        session("m", true, true),
        session("w1", false, true),
        session("w2", false, true),
        session("w3", false, true),
    ]));

    // Vertical split attaches w1 read-only in extra_slots with size: None (no PTY resize).
    let split = keys(&mut app, "^v");
    assert_eq!(app.layout.kind, crate::layout::LayoutKind::DualVertical);
    assert_eq!(app.extra_slots.len(), 1);
    assert_eq!(app.extra_slots[0].id, "w1");
    assert!(split.iter().any(|e| matches!(
        e,
        Effect::Attach {
            id,
            read_only: true,
            size: None,
            lease: None,
            ..
        } if id == "w1"
    )));

    // Ctrl-g o switches focus to slot 1 (w1) and moves main to extra_slots.
    keys(&mut app, "^o");
    assert_eq!(app.focused_slot, 1);
    assert_eq!(app.target.as_deref(), Some("w1"));
    assert_eq!(app.extra_slots[0].id, "m");

    // Ctrl-g z zooms focused pane (hiding dock and extra_slots).
    keys(&mut app, "^z");
    assert_eq!(app.layout.kind, crate::layout::LayoutKind::Zoom);
    assert!(app.extra_slots.is_empty());

    // Ctrl-g f opens 2x2 Wall with 3 extra read-only slots; pressing '2' zooms tile 2.
    keys(&mut app, "^f");
    assert_eq!(app.layout.kind, crate::layout::LayoutKind::Wall);
    assert_eq!(app.extra_slots.len(), 3);
    keys(&mut app, "2");
    assert_eq!(app.layout.kind, crate::layout::LayoutKind::Zoom);
    assert_eq!(app.target.as_deref(), Some("w1"));
}

#[test]
fn dock_priority_sort_busy_counter_alt_step_and_last_worker_toggle() {
    let mut app = App::new(160, 48);
    let idle = session("w1", false, true);
    let mut working = session("w2", false, true);
    working.status = "working".into();
    let mut dialog = session("w3", false, true);
    dialog.status = "dialog".into();

    app.update(Event::Sessions(vec![
        session("m", true, true),
        idle,
        working,
        dialog,
    ]));

    // Priority order: dialog (w3) -> busy/working (w2) -> idle (w1), with slot 0 MAIN pinned first.
    let order: Vec<&str> = app.workers().iter().map(|w| w.id.as_str()).collect();
    assert_eq!(order, vec!["w3", "w2", "w1"]);
    let fleet: Vec<&str> = app.fleet_order().iter().map(|w| w.id.as_str()).collect();
    assert_eq!(fleet, vec!["m", "w3", "w2", "w1"]);

    // Top telemetry bar counters match Fleet dialog/busy totals.
    let rendered = screen(&app, 160, 48);
    assert!(
        rendered.contains("[! 1 dialog]") && rendered.contains("1 busy"),
        "{rendered}"
    );

    // Alt+Down steps through 0..N (m -> w3 -> w2), Alt+Up reaches back to slot 0 (m), Ctrl-g ; toggles.
    app.update(Event::Key(KeyEvent::new(KeyCode::Down, KeyModifiers::ALT)));
    assert_eq!(app.target.as_deref(), Some("w3"));
    app.update(Event::Key(KeyEvent::new(KeyCode::Down, KeyModifiers::ALT)));
    assert_eq!(app.target.as_deref(), Some("w2"));
    keys(&mut app, "^;");
    assert_eq!(app.target.as_deref(), Some("w3"));
    keys(&mut app, "^;");
    assert_eq!(app.target.as_deref(), Some("w2"));
    app.update(Event::Key(KeyEvent::new(KeyCode::Up, KeyModifiers::ALT)));
    assert_eq!(app.target.as_deref(), Some("w3"));
    app.update(Event::Key(KeyEvent::new(KeyCode::Up, KeyModifiers::ALT)));
    assert_eq!(app.target.as_deref(), Some("m"));
}

#[test]
fn palette_spawn_swap_lifecycle_and_interactive_mailbox_flow() {
    let mut app = App::new(140, 40);
    app.mailbox_configured = true;
    app.update(Event::Sessions(vec![
        session("m", true, true),
        session("w1", false, true),
    ]));
    keys(&mut app, "^p");
    assert_eq!(app.panel, Panel::Palette);
    for ch in ['w', '1'] {
        app.update(Event::Key(KeyEvent::new(
            KeyCode::Char(ch),
            KeyModifiers::NONE,
        )));
    }
    app.update(Event::Key(KeyEvent::new(
        KeyCode::Enter,
        KeyModifiers::NONE,
    )));
    assert_eq!(app.panel, Panel::Native);
    assert_eq!(app.target.as_deref(), Some("w1"));

    keys(&mut app, "^n");
    assert_eq!(app.panel, Panel::SpawnModal);
    for ch in ['w', '2'] {
        app.update(Event::Key(KeyEvent::new(
            KeyCode::Char(ch),
            KeyModifiers::NONE,
        )));
    }
    let spawn_eff = app.update(Event::Key(KeyEvent::new(
        KeyCode::Enter,
        KeyModifiers::NONE,
    )));
    assert_eq!(
        spawn_eff,
        vec![Effect::SpawnDesk {
            plan: crate::provision::LaunchPlan {
                name: "w2".into(),
                runtime: "agy".into(),
                workdir: crate::provision::Workdir::AdapterWorktree,
                argv: vec!["agy".into()],
                profile: Some("agy".into()),
                labels: std::collections::BTreeMap::from([(
                    "pmcp.role".to_string(),
                    "worker".to_string()
                )]),
            },
            show: false,
        }]
    );

    app.update(Event::Mailbox(Some(vec![
        "msg-1 thread=t1 reply=none".into(),
        "msg-2 thread=t2 reply=msg-1".into(),
    ])));
    assert_eq!(app.panel, Panel::Mailbox);
    let ack_eff = app.update(Event::Key(KeyEvent::new(
        KeyCode::Char('a'),
        KeyModifiers::NONE,
    )));
    assert_eq!(ack_eff, vec![Effect::AckMail { id: "msg-1".into() }]);
    app.update(Event::Key(KeyEvent::new(
        KeyCode::Char('r'),
        KeyModifiers::NONE,
    )));
    for ch in ['o', 'k'] {
        app.update(Event::Key(KeyEvent::new(
            KeyCode::Char(ch),
            KeyModifiers::NONE,
        )));
    }
    let reply_eff = app.update(Event::Key(KeyEvent::new(
        KeyCode::Enter,
        KeyModifiers::NONE,
    )));
    assert_eq!(
        reply_eff,
        vec![Effect::ReplyMail {
            id: "msg-1".into(),
            text: "ok".into(),
        }]
    );
}

#[test]
fn m7_m8_m9_cockpit_stall_collapse_cycles_diff_and_sysmon() {
    let mut app = App::new(140, 40);
    let mut main_s = session("m", true, true);
    main_s.status = "idle".into();
    main_s.cwd = Some("/tmp/repo".into());
    let mut stalled_s = session("w1", false, true);
    stalled_s.status = "busy".into();
    stalled_s.idle_ms = 301_000;
    let mut idle_s = session("w2", false, true);
    idle_s.status = "idle".into();

    assert!(!is_stalled(&main_s));
    assert!(is_stalled(&stalled_s));

    app.update(Event::Sessions(vec![main_s, stalled_s, idle_s]));

    let text_before: String = dock_styled_lines(&app, 0, 20)
        .into_iter()
        .map(|l| {
            l.spans
                .into_iter()
                .map(|s| s.content.into_owned())
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("\n");
    assert!(text_before.contains("[STALL]"));
    assert!(text_before.contains("n-w2"));

    keys(&mut app, "^I");
    assert!(app.dock_idle_collapsed);
    let text_collapsed: String = dock_styled_lines(&app, 0, 20)
        .into_iter()
        .map(|l| {
            l.spans
                .into_iter()
                .map(|s| s.content.into_owned())
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("\n");
    assert!(text_collapsed.contains("IDLE (1)"));
    assert!(!text_collapsed.contains("n-w2"));

    assert_eq!(app.group_by, GroupBy::Status);
    keys(&mut app, "^G");
    assert_eq!(app.group_by, GroupBy::Team);
    keys(&mut app, "^G");
    assert_eq!(app.group_by, GroupBy::Runtime);

    assert_eq!(app.theme, ThemeKind::Dark);
    keys(&mut app, "^T");
    assert_eq!(app.theme, ThemeKind::Light);

    let diff_eff = keys(&mut app, "^D");
    assert!(matches!(diff_eff.as_slice(), [Effect::ReadGitDiff { .. }]));
    app.update(Event::GitDiff {
        id: "m".into(),
        lines: vec!["diff --git a/x b/x".into()],
    });
    assert_eq!(app.panel, Panel::GitDiff);
    app.update(Event::Key(KeyEvent::new(
        KeyCode::Char('q'),
        KeyModifiers::NONE,
    )));
    assert_eq!(app.panel, Panel::Native);

    app.update(Event::Key(KeyEvent::new(KeyCode::F(2), KeyModifiers::NONE)));
    assert_eq!(app.panel, Panel::SystemMonitor);
    app.update(Event::SystemStats(SystemSnapshot {
        cpu_pct: 42,
        mem_used_mb: 1024,
        mem_total_mb: 4096,
        swap_used_mb: 0,
        swap_total_mb: 0,
        load_avg: (1.0, 0.8, 0.5),
        cgroup_used_mb: None,
        cgroup_limit_mb: None,
        agents: vec![AgentProcStats {
            id: "w1".into(),
            name: "n-w1".into(),
            pid: 1234,
            rss_mb: 128,
            child_count: 1,
            cpu_pct: 12,
        }],
    }));
    let sys_scr = screen(&app, 140, 40);
    assert!(
        sys_scr.contains("HOST CPU")
            && sys_scr.contains("HOST RAM")
            && sys_scr.contains("AGENTS BY RESOURCE"),
        "{sys_scr}"
    );
    app.update(Event::Key(KeyEvent::new(
        KeyCode::Char('s'),
        KeyModifiers::NONE,
    )));
    assert_eq!(app.sysmon_sort, crate::sysmon::SysmonSort::Cpu);
    let eff = app.update(Event::Key(KeyEvent::new(
        KeyCode::Enter,
        KeyModifiers::NONE,
    )));
    assert_eq!(app.panel, Panel::Native);
    assert_eq!(app.target.as_deref(), Some("w1"));
    assert!(
        eff.iter()
            .any(|e| matches!(e, Effect::Attach { id, .. } if id == "w1"))
    );

    keys(&mut app, "^i");
    assert_eq!(app.panel, Panel::SystemMonitor);
}

#[test]
fn m10_prefix_armed_mouse_parity_border_clean_copy_and_accessibility() {
    use crossterm::event::{MouseButton, MouseEvent, MouseEventKind};

    let mut app = App::new(160, 48);
    let mut w1 = session("w1", false, true);
    w1.status = "idle".into();
    w1.git_branch = Some("main".into());
    w1.git_pill = Some("M2 +5/-1".into());
    app.update(Event::Sessions(vec![session("m", true, true), w1]));
    app.update(Event::Output {
        serial: 1,
        bytes: b"hello inner world\r\nsecond row text".to_vec(),
    });

    // 1. Ctrl-g arms prefix guide in bottom bar.
    app.update(Event::Key(KeyEvent::new(
        KeyCode::Char('g'),
        KeyModifiers::CONTROL,
    )));
    assert!(app.keys.is_armed());
    let armed = screen(&app, 160, 48);
    assert!(
        armed.contains("[ PREFIX: Ctrl-g ]") && armed.contains("[c] Control"),
        "{armed}"
    );
    app.update(Event::Key(KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE)));
    assert!(!app.keys.is_armed());

    let p = crate::layout::plan(160, 48).unwrap();
    let click = |y: u16, x: u16| {
        Event::Mouse(MouseEvent {
            kind: MouseEventKind::Down(MouseButton::Left),
            column: x,
            row: y,
            modifiers: KeyModifiers::NONE,
        })
    };

    // 2. Inner-pane drag selection copies ONLY inner VT100 cells, never box borders.
    let inner = crate::layout::pane_inner(p.main);
    app.update(click(inner.y, inner.x));
    app.update(Event::Mouse(MouseEvent {
        kind: MouseEventKind::Drag(MouseButton::Left),
        column: inner.x + 16,
        row: inner.y,
        modifiers: KeyModifiers::NONE,
    }));
    let up = app.update(Event::Mouse(MouseEvent {
        kind: MouseEventKind::Up(MouseButton::Left),
        column: inner.x + 16,
        row: inner.y,
        modifiers: KeyModifiers::NONE,
    }));
    assert_eq!(up, vec![Effect::CopyClipboard("hello inner world".into())]);

    // 3. Single-click Fleet sidebar row observes worker; double-click acquires CONTROL ON.
    let dock = p.dock.unwrap();
    let (fleet_rect, _) = crate::layout::dock_sections(dock);
    let fleet_inner = crate::layout::pane_inner(fleet_rect);
    let mut w1_y = None;
    for row in 0..fleet_inner.height as usize {
        if let Some(crate::summary::FleetHit::Session(id)) = crate::summary::fleet_hit_at(
            &app,
            0,
            fleet_inner.height as usize,
            fleet_inner.width as usize,
            row,
        ) && id == "w1"
        {
            w1_y = Some(fleet_inner.y + row as u16);
            break;
        }
    }
    let click_y = w1_y.expect("w1 row in fleet sidebar");
    app.update(click(click_y, fleet_inner.x + 2));
    assert_eq!(app.target.as_deref(), Some("w1"));
    assert_eq!(app.phase, crate::events::Phase::ReadOnly);

    let dbl = app.update(click(click_y, fleet_inner.x + 2));
    assert!(dbl.contains(&Effect::Acquire { id: "w1".into() }));
    app.update(Event::ControlFailed(crate::events::Failure::new(
        "test", "reset", "ok",
    )));
    app.update(Event::Key(KeyEvent::new(KeyCode::Home, KeyModifiers::ALT)));
    assert_eq!(app.target.as_deref(), Some("m"));

    // 4. Drag sidebar divider resizes dock cleanly.
    app.update(click(dock.y + 4, dock.x));
    app.update(Event::Mouse(MouseEvent {
        kind: MouseEventKind::Drag(MouseButton::Left),
        column: 112,
        row: dock.y + 4,
        modifiers: KeyModifiers::NONE,
    }));
    app.update(Event::Mouse(MouseEvent {
        kind: MouseEventKind::Up(MouseButton::Left),
        column: 112,
        row: dock.y + 4,
        modifiers: KeyModifiers::NONE,
    }));
    assert_eq!(app.layout.dock_cols, Some(48));

    // 5. Click top bar [!] dialog badge opens ApprovalQueue.
    let (_, badge) = crate::summary::top_bar_line(&app, 0);
    let (bx0, _) = badge.unwrap();
    app.update(click(0, bx0 + 1));
    assert_eq!(app.panel, Panel::ApprovalQueue);

    // 6. Accessibility flags render cleanly without rounded glyphs when --ascii-borders is set.
    app.panel = Panel::Native;
    app.ascii_borders = true;
    app.reduce_motion = true;
    app.no_color = true;
    let ascii_view = screen(&app, 80, 24);
    assert!(
        ascii_view.contains("--+") && ascii_view.contains('|') && !ascii_view.contains('╭'),
        "{ascii_view}"
    );
}

#[test]
fn m10_floating_modal_clears_adjacent_wide_cjk_cells_and_polishes_chrome() {
    let mut app = App::new(160, 48);
    let mut main_s = session("m", true, true);
    main_s.cols = 118;
    main_s.rows = 44;
    app.update(Event::Sessions(vec![main_s, session("w1", false, true)]));

    // #23 & #24: Empty LIVE EVENTS placeholder is clean, bottom border has single space,
    // and selected slot 0 keeps its star symbol in both Unicode and ASCII modes.
    let uni = screen(&app, 160, 48);
    assert!(uni.contains("No live events yet."), "{uni}");
    assert!(uni.contains("▸ \u{2605} 0 n-m"), "{uni}");
    assert!(uni.contains("-- [Click / Ctrl-g c: Take Control]"), "{uni}");
    assert!(!uni.contains("--  ["), "{uni}");

    app.ascii_borders = true;
    let asc = screen(&app, 160, 48);
    assert!(asc.contains("> * 0 n-m"), "{asc}");
    app.ascii_borders = false;

    // #22: Wide CJK characters straddling centered modal left/right edges are cleared cleanly.
    let wide_row = "\u{AC00}".repeat(58);
    let mut payload = String::new();
    for _ in 0..24 {
        payload.push_str(&wide_row);
        payload.push_str("\r\n");
    }
    app.update(Event::Output {
        serial: 1,
        bytes: payload.into_bytes(),
    });
    keys(&mut app, "^p");
    assert_eq!(app.panel, Panel::Palette);

    let modal =
        crate::layout::centered_rect(72, 62, 54, 14, ratatui::layout::Rect::new(0, 1, 160, 46));
    let mut t = Terminal::new(TestBackend::new(160, 48)).unwrap();
    t.draw(|f| draw(f, &app)).unwrap();
    let buf = t.backend().buffer();
    for y in modal.y..modal.y + modal.height {
        let left_adj = buf[(modal.x - 1, y)].symbol();
        assert_eq!(
            crate::summary::display_width(left_adj),
            1,
            "straddling wide cell at ({}, {y}): {left_adj:?}",
            modal.x - 1
        );
        let left_border = buf[(modal.x, y)].symbol();
        assert!(
            matches!(left_border, "╭" | "│" | "╰"),
            "corrupted modal left border at ({}, {y}): {left_border:?}",
            modal.x
        );
    }
}

#[test]
fn double_clicking_busy_fleet_row_stays_read_only_with_soft_notice() {
    let mut app = App::new(160, 48);
    let mut busy_w1 = session("w1", false, true);
    busy_w1.status = "busy".into();
    let mut working_w2 = session("w2", false, true);
    working_w2.status = "working".into();
    app.update(Event::Sessions(vec![
        session("m", true, true),
        busy_w1,
        working_w2,
    ]));

    let eff1 = app.click_fleet_session("w1".into());
    assert!(
        eff1.iter()
            .any(|e| matches!(e, Effect::Attach { id, read_only: true, .. } if id == "w1"))
    );
    let eff2 = app.click_fleet_session("w1".into());
    assert!(
        !eff2.iter().any(|e| matches!(e, Effect::Acquire { .. })),
        "unexpected Acquire: {eff2:?}"
    );
    assert_eq!(app.phase, crate::events::Phase::ReadOnly);
    assert!(app.failure.is_none());
    assert_eq!(
        app.notice.as_deref(),
        Some("n-w1 is mid-turn; staying in OBSERVE")
    );
    let scr = screen(&app, 160, 48);
    assert!(
        scr.contains("n-w1 is mid-turn; staying in OBSERVE"),
        "{scr}"
    );

    app.click_fleet_session("w2".into());
    let eff_w2 = app.click_fleet_session("w2".into());
    assert!(!eff_w2.iter().any(|e| matches!(e, Effect::Acquire { .. })));
    assert_eq!(
        app.notice.as_deref(),
        Some("n-w2 is mid-turn; staying in OBSERVE")
    );
}

#[test]
fn explicit_target_busy_control_failure_softens_to_notice_with_desk_name() {
    let mut app = App::new(160, 48);
    app.update(Event::Sessions(vec![
        session("m", true, true),
        session("w1", false, true),
    ]));
    keys(&mut app, "^1");
    keys(&mut app, "^c");
    assert_eq!(app.phase, crate::events::Phase::Acquiring);

    let busy = crate::events::Failure::new("control", "target_busy", "mid-turn");
    let eff = app.update(Event::ControlFailed(busy));
    assert_eq!(eff, vec![attach("w1", 3)]);
    assert_eq!(app.phase, crate::events::Phase::ReadOnly);
    assert!(app.failure.is_none());
    assert_eq!(
        app.notice.as_deref(),
        Some("n-w1 is mid-turn; staying in OBSERVE")
    );
}

#[test]
fn failure_clears_on_session_switch_but_stays_on_same_target_error() {
    let mut app = App::new(160, 48);
    app.update(Event::Sessions(vec![
        session("m", true, true),
        session("w1", false, true),
        session("w2", false, true),
    ]));
    // Same-session non-busy ControlFailed retains failure box.
    keys(&mut app, "^c");
    let refused = crate::events::Failure::new("attach", "attach_refused", "busy");
    app.update(Event::ControlFailed(refused));
    assert!(app.failure.is_some());

    // Switching via observe_session clears failure.
    app.observe_session("w1".into());
    assert!(app.failure.is_none());

    // Switching via Alt+Down, Alt+0, and Alt+2 clears failure.
    app.failure = Some(crate::events::Failure::new("x", "y", "hint"));
    app.update(Event::Key(KeyEvent::new(KeyCode::Down, KeyModifiers::ALT)));
    assert!(app.failure.is_none());

    app.failure = Some(crate::events::Failure::new("x", "y", "hint"));
    app.update(Event::Key(KeyEvent::new(
        KeyCode::Char('0'),
        KeyModifiers::ALT,
    )));
    assert!(app.failure.is_none());

    app.failure = Some(crate::events::Failure::new("x", "y", "hint"));
    app.update(Event::Key(KeyEvent::new(
        KeyCode::Char('2'),
        KeyModifiers::ALT,
    )));
    assert!(app.failure.is_none());

    // Clicking another fleet row clears failure too.
    app.failure = Some(crate::events::Failure::new("x", "y", "hint"));
    app.click_fleet_session("w1".into());
    assert!(app.failure.is_none());
}

#[test]
fn esc_and_click_inside_error_box_dismiss_failure_toast() {
    let mut app = App::new(160, 48);
    app.update(Event::Sessions(vec![session("m", true, true)]));
    app.failure = Some(crate::events::Failure::new("control", "err", "some error"));
    let scr = screen(&app, 160, 48);
    assert!(scr.contains("[Click / Esc / Ctrl-g !: dismiss]"), "{scr}");

    // Esc in ReadOnly + Native clears failure.
    let eff = app.update(Event::Key(KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE)));
    assert!(eff.is_empty());
    assert!(app.failure.is_none());

    // Click inside failure_toast_rect clears failure.
    app.failure = Some(crate::events::Failure::new("control", "err", "some error"));
    let p = crate::layout::plan_with(160, 48, app.layout).unwrap();
    let toast = crate::layout::failure_toast_rect(p.main).unwrap();
    let click = crossterm::event::MouseEvent {
        kind: crossterm::event::MouseEventKind::Down(crossterm::event::MouseButton::Left),
        column: toast.x + 2,
        row: toast.y + 1,
        modifiers: KeyModifiers::NONE,
    };
    let eff = app.update(Event::Mouse(click));
    assert!(eff.is_empty());
    assert!(app.failure.is_none());

    // While Controlled, Esc still forwards to the PTY.
    keys(&mut app, "^c");
    app.update(Event::Leased { token: "t".into() });
    app.update(Event::Writable { serial: 2 });
    assert_eq!(app.phase, crate::events::Phase::Controlled);
    let eff = app.update(Event::Key(KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE)));
    assert_eq!(
        eff,
        vec![Effect::Input {
            serial: 2,
            bytes: vec![0x1b],
        }]
    );
}

#[test]
fn push_ticker_prefixes_hhmm_and_deduplicates_consecutive_events() {
    let mut app = App::new(160, 48);
    app.push_ticker("dialog: nova (claude)".into());
    app.push_ticker("dialog: nova (claude)".into());
    app.push_ticker("dialog: ari (agy)".into());
    app.push_ticker("dialog: nova (claude)".into());

    assert_eq!(app.event_ticker.len(), 3);
    for entry in &app.event_ticker {
        let bytes = entry.as_bytes();
        assert!(
            bytes.len() > 6
                && bytes[0].is_ascii_digit()
                && bytes[1].is_ascii_digit()
                && bytes[2] == b':'
                && bytes[3].is_ascii_digit()
                && bytes[4].is_ascii_digit()
                && bytes[5] == b' ',
            "missing HH:MM prefix in {entry:?}"
        );
    }
    assert!(app.event_ticker[0].ends_with(" dialog: nova (claude)"));
    assert!(app.event_ticker[1].ends_with(" dialog: ari (agy)"));
    assert!(app.event_ticker[2].ends_with(" dialog: nova (claude)"));
}
