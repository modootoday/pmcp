// pmcp-tui as a library: the state machine, layout and widgets, kept free of the real terminal so
// tests drive them with events and render into a test buffer.
mod actions;
pub mod approval;
mod control;
#[cfg(test)]
mod control_tests;
pub mod copy_mode;
pub mod draw;
pub mod events;
pub mod exec;
pub mod host;
pub mod hud;
pub mod input;
pub mod keys;
pub mod layout;
pub mod mailbox_panel;
pub mod modals;
mod panels;
pub mod persist;
pub mod provision;
pub mod screen;
pub mod spawn_wizard;
pub mod state;
#[cfg(test)]
mod state_tests;
pub mod summary;
pub mod sysmon;
pub mod theme;
pub mod vcs;
