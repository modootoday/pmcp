use crate::state::{App, Effect, Event, Failure, Panel, Phase};
use crate::state_tests::{attach, keys, screen, session};

fn controlled() -> App {
    let mut app = App::new(160, 48);
    app.update(Event::Sessions(vec![
        session("m", true, true),
        session("w1", false, true),
    ]));
    assert_eq!(
        keys(&mut app, "^c"),
        vec![Effect::Acquire { id: "m".into() }]
    );
    assert_eq!(app.phase, Phase::Acquiring);
    let effects = app.update(Event::Leased { token: "t".into() });
    let writable = Effect::Attach {
        id: "m".into(),
        serial: 2,
        read_only: false,
        size: Some((118, 44)),
        lease: Some("t".into()),
    };
    assert_eq!(effects, vec![Effect::Detach { serial: 1 }, writable]);
    assert_eq!(app.phase, Phase::Connecting);
    // Typing waits for pmcp-pty to accept the writable attach.
    assert!(keys(&mut app, "x").is_empty());
    app.update(Event::Writable { serial: 2 });
    assert_eq!(app.phase, Phase::Controlled);
    app
}

#[test]
fn control_is_the_lease_then_a_writable_attach_and_keys_flow_only_then() {
    let mut app = controlled();
    assert_eq!(
        keys(&mut app, "hi"),
        vec![
            Effect::Input {
                serial: 2,
                bytes: b"h".to_vec()
            },
            Effect::Input {
                serial: 2,
                bytes: b"i".to_vec()
            },
        ]
    );
    let paste = app.update(Event::Paste("a\nb".into()));
    assert_eq!(
        paste,
        vec![Effect::Input {
            serial: 2,
            bytes: b"a\rb".to_vec()
        }]
    );
    let scr = screen(&app, 160, 48);
    assert!(
        scr.contains("CONTROL ON") && scr.contains("INPUT LIVE"),
        "{scr}"
    );
    // The lease is renewed every sixth list refresh while held.
    let renewals: usize = (0..12)
        .map(|_| app.update(Event::Sessions(app.sessions.clone())).len())
        .sum();
    assert_eq!(renewals, 2);
    // A terminal resize resizes the controlled session to the new inner pane.
    let resized = app.update(Event::Resize {
        cols: 100,
        rows: 30,
    });
    assert_eq!(
        resized,
        vec![Effect::ResizePty {
            id: "m".into(),
            cols: 98,
            rows: 25
        }]
    );
}

#[test]
fn leaving_gives_control_back_first_and_then_runs_the_action() {
    let mut app = controlled();
    let effects = keys(&mut app, "^1");
    let release = Effect::Release {
        id: "m".into(),
        token: "t".into(),
    };
    assert_eq!(
        effects,
        vec![
            Effect::Detach { serial: 2 },
            Effect::ResizePty {
                id: "m".into(),
                cols: 30,
                rows: 6
            },
            release
        ]
    );
    assert_eq!(app.phase, Phase::Releasing);
    assert!(keys(&mut app, "x").is_empty());
    let after = app.update(Event::Released);
    assert_eq!(after, vec![attach("w1", 3)]);
    assert_eq!((app.phase, app.held_token()), (Phase::ReadOnly, None));
}

#[test]
fn a_failed_release_is_control_unknown_and_blocks_input_until_retried() {
    let mut app = controlled();
    keys(&mut app, "^r");
    app.update(Event::ReleaseFailed(Failure::new(
        "release", "lease", "taken",
    )));
    assert_eq!(app.phase, Phase::Uncertain);
    assert!(keys(&mut app, "typed").is_empty());
    keys(&mut app, "^m");
    assert_eq!(app.failure.as_ref().unwrap().code, "control_unknown");
    let scr = screen(&app, 160, 48);
    assert!(
        scr.contains("CONTROL UNKNOWN") && scr.contains("INPUT OFF"),
        "{scr}"
    );
    let retry = keys(&mut app, "^r");
    assert_eq!(
        retry,
        vec![Effect::Release {
            id: "m".into(),
            token: "t".into()
        }]
    );
}

#[test]
fn a_busy_session_or_a_refused_attach_leaves_the_view_read_only() {
    let mut app = App::new(160, 48);
    app.update(Event::Sessions(vec![session("m", true, true)]));
    keys(&mut app, "^c");
    let busy = Failure::new("control", "target_busy", "mid-turn");
    // No lease was taken, so nothing is released; the read-only view comes back.
    assert_eq!(app.update(Event::ControlFailed(busy)), vec![attach("m", 2)]);
    assert_eq!(app.phase, Phase::ReadOnly);
    let mut app = controlled();
    let refused = Failure::new("attach", "attach_refused", "lease");
    let effects = app.update(Event::ControlFailed(refused));
    assert_eq!(
        effects,
        vec![
            Effect::Detach { serial: 2 },
            Effect::ResizePty {
                id: "m".into(),
                cols: 30,
                rows: 6
            },
            Effect::Release {
                id: "m".into(),
                token: "t".into()
            }
        ]
    );
    // A writer that drops while controlling also gives the lease back.
    let mut app = controlled();
    let lost = app.update(Event::Closed { serial: 2 });
    assert_eq!(
        lost,
        vec![
            Effect::ResizePty {
                id: "m".into(),
                cols: 30,
                rows: 6
            },
            Effect::Release {
                id: "m".into(),
                token: "t".into()
            }
        ]
    );
    assert_eq!(app.failure.as_ref().unwrap().code, "writer_lost");
}

#[test]
fn history_and_mailbox_panels_scroll_and_return_without_typing() {
    let mut app = App::new(100, 30);
    app.update(Event::Sessions(vec![session("m", true, true)]));
    assert_eq!(
        keys(&mut app, "^h"),
        vec![Effect::ReadHistory { id: "m".into() }]
    );
    let text: String = (0..3000).map(|i| format!("line {i}\n")).collect();
    app.update(Event::History {
        id: "m".into(),
        text,
    });
    assert_eq!(app.panel, Panel::History);
    assert_eq!(app.history.len(), 2001, "2000 lines and the header");
    assert!(screen(&app, 100, 30).contains("line 2999"));
    keys(&mut app, "q");
    assert_eq!(app.panel, Panel::Native);
    keys(&mut app, "^b");
    assert_eq!(app.failure.as_ref().unwrap().code, "mailbox_not_configured");
    app.mailbox_configured = true;
    assert_eq!(keys(&mut app, "^b"), vec![Effect::ReadMailbox]);
    app.update(Event::Mailbox(Some(vec!["m1 thread=t1 reply=none".into()])));
    let shown = screen(&app, 100, 30);
    assert!(shown.contains("MAILBOX / metadata only") && shown.contains("m1 thread=t1"));
    assert!(keys(&mut app, "x").is_empty());
}

#[test]
fn clicking_take_control_button_on_wide_pane_acquires_and_release_clicks_back() {
    use crossterm::event::{KeyModifiers, MouseButton, MouseEvent, MouseEventKind};

    let mut app = App::new(240, 50);
    let mut s = session("m", true, true);
    s.cols = 120;
    s.rows = 40;
    app.update(Event::Sessions(vec![s]));

    let scr = screen(&app, 240, 50);
    let (btn_y, btn_line) = scr
        .lines()
        .enumerate()
        .find(|(_, l)| l.contains("[Click / Ctrl-g c: Take Control]"))
        .expect("take control button must be rendered");
    let btn_x = btn_line
        .find("[Click / Ctrl-g c: Take Control]")
        .map(|byte_idx| btn_line[..byte_idx].chars().count() as u16)
        .unwrap();

    // Clicking empty border on the far right should not trigger control.
    let miss = app.update(Event::Mouse(MouseEvent {
        kind: MouseEventKind::Down(MouseButton::Left),
        column: 185,
        row: btn_y as u16,
        modifiers: KeyModifiers::NONE,
    }));
    assert!(miss.is_empty(), "{miss:?}");

    // Clicking directly on the rendered Take Control label must emit Acquire.
    let hit = app.update(Event::Mouse(MouseEvent {
        kind: MouseEventKind::Down(MouseButton::Left),
        column: btn_x + 4,
        row: btn_y as u16,
        modifiers: KeyModifiers::NONE,
    }));
    assert_eq!(hit, vec![Effect::Acquire { id: "m".into() }]);

    app.update(Event::Leased { token: "t".into() });
    app.update(Event::Writable { serial: 2 });
    assert_eq!(app.phase, Phase::Controlled);

    let scr2 = screen(&app, 240, 50);
    let (rel_y, rel_line) = scr2
        .lines()
        .enumerate()
        .find(|(_, l)| l.contains("LEASE ACTIVE [Ctrl-g r / Click: Release]"))
        .expect("release button must be rendered");
    let rel_x = rel_line
        .find("LEASE ACTIVE")
        .map(|byte_idx| rel_line[..byte_idx].chars().count() as u16)
        .unwrap();
    let rel = app.update(Event::Mouse(MouseEvent {
        kind: MouseEventKind::Down(MouseButton::Left),
        column: rel_x + 2,
        row: rel_y as u16,
        modifiers: KeyModifiers::NONE,
    }));
    assert!(
        rel.iter()
            .any(|e| matches!(e, Effect::Release { id, .. } if id == "m")),
        "{rel:?}"
    );
}

#[test]
fn sole_viewer_auto_resizes_after_external_detach_and_never_shrinks_on_release() {
    let mut app = App::new(200, 50);
    let (want_cols, want_rows) = app.pane().unwrap();
    assert!(want_cols > 120);

    // While an external tmux attacher is present (humans=1), read-only observe does not resize.
    let mut shared = session("w1", true, true);
    shared.cols = 120;
    shared.rows = 40;
    shared.humans = Some(1);
    let initial = app.update(Event::Sessions(vec![shared.clone()]));
    assert_eq!(initial, vec![attach("w1", 1)]);

    // External tmux pane detaches (humans drops to 0); pmcp-tui becomes sole viewer and fits pane.
    let mut solo = shared;
    solo.humans = Some(0);
    solo.status = "busy".into();
    solo.state_source = Some("hook".into());
    solo.active_tool = Some("Bash".into());
    let fitted = app.update(Event::Sessions(vec![solo.clone()]));
    assert_eq!(
        fitted,
        vec![Effect::ResizePty {
            id: "w1".into(),
            cols: want_cols,
            rows: want_rows,
        }]
    );

    // HUD surfaces active_tool and authoritative hook state_source.
    let scr = screen(&app, 200, 50);
    assert!(scr.contains("tool:Bash"), "{scr}");
    assert!(scr.contains("[hook]"), "{scr}");

    // Terminal resize in OBSERVE mode resizes the sole-viewer session.
    let resized = app.update(Event::Resize {
        cols: 220,
        rows: 54,
    });
    let (new_cols, new_rows) = app.pane().unwrap();
    assert_eq!(
        resized,
        vec![Effect::ResizePty {
            id: "w1".into(),
            cols: new_cols,
            rows: new_rows,
        }]
    );

    // Taking control and releasing does not shrink the sole-viewer session back to 120x40.
    solo.cols = new_cols;
    solo.rows = new_rows;
    solo.status = "idle".into();
    solo.active_tool = None;
    app.update(Event::Sessions(vec![solo]));
    assert_eq!(
        keys(&mut app, "^c"),
        vec![Effect::Acquire { id: "w1".into() }]
    );
    app.update(Event::Leased { token: "t".into() });
    app.update(Event::Writable { serial: 2 });
    let released = keys(&mut app, "^r");
    assert!(
        !released
            .iter()
            .any(|e| matches!(e, Effect::ResizePty { .. })),
        "sole viewer release must not shrink session: {released:?}"
    );
}

#[test]
fn a_second_cockpit_on_the_same_session_stops_the_auto_resize() {
    let mut app = App::new(200, 50);
    let mut seen = session("w1", true, true);
    seen.cols = 120;
    seen.rows = 40;
    seen.humans = Some(0);
    seen.viewers = Some(1);
    let first = app.update(Event::Sessions(vec![seen.clone()]));
    assert_eq!(first, vec![attach("w1", 1)]);

    // This cockpit is attached now, so two viewers means another cockpit shares the session.
    seen.viewers = Some(2);
    let shared = app.update(Event::Sessions(vec![seen.clone()]));
    assert!(
        !shared.iter().any(|e| matches!(e, Effect::ResizePty { .. })),
        "a shared session must keep its size: {shared:?}"
    );

    seen.viewers = Some(1);
    let alone = app.update(Event::Sessions(vec![seen]));
    assert!(
        alone.iter().any(|e| matches!(e, Effect::ResizePty { .. })),
        "the only viewer fits the session to its pane: {alone:?}"
    );
}

#[test]
fn the_last_screen_and_a_list_failure_clear_when_an_empty_list_arrives() {
    let mut app = App::new(160, 48);
    app.update(Event::Sessions(vec![session("w1", true, true)]));
    assert!(app.parser.is_some());

    // The daemon went away: the attach closes and the list fails, then it answers with nothing.
    app.update(Event::Closed { serial: 1 });
    app.update(Event::Failed(Failure::new(
        "list",
        "host_unreachable",
        "gone",
    )));
    assert!(app.failure.is_some());
    app.update(Event::Sessions(Vec::new()));
    assert!(app.failure.is_none());
    assert!(app.parser.is_none());
    assert!(app.target.is_none());
}

#[test]
fn a_failure_of_another_action_survives_a_list_refresh() {
    let mut app = App::new(160, 48);
    app.update(Event::Failed(Failure::new("spawn", "workdir_failed", "no")));
    app.update(Event::Sessions(vec![session("w1", true, true)]));
    assert!(app.failure.is_some());
}
