use serde_json::{Value, json};
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SavedPrefs {
    pub dock_cols: Option<u16>,
    pub split_pct: Option<u16>,
    pub dock_idle_collapsed: Option<bool>,
    pub theme: Option<String>,
    pub group_by: Option<String>,
    pub mouse_enabled: Option<bool>,
    pub main_desk: Option<String>,
    pub ascii_borders: Option<bool>,
    pub reduce_motion: Option<bool>,
}

pub fn default_path() -> Option<PathBuf> {
    if let Some(xdg) = std::env::var_os("XDG_STATE_HOME").filter(|s| !s.is_empty()) {
        return Some(PathBuf::from(xdg).join("pmcp").join("tui-layout.json"));
    }
    let home = std::env::var_os("HOME").filter(|s| !s.is_empty())?;
    Some(
        PathBuf::from(home)
            .join(".local")
            .join("state")
            .join("pmcp")
            .join("tui-layout.json"),
    )
}

pub fn load_from(path: &Path) -> SavedPrefs {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return SavedPrefs::default();
    };
    let Ok(v) = serde_json::from_str::<Value>(&raw) else {
        return SavedPrefs::default();
    };
    SavedPrefs {
        dock_cols: v["dock_cols"].as_u64().map(|n| n as u16),
        split_pct: v["split_pct"].as_u64().map(|n| n as u16),
        dock_idle_collapsed: v["dock_idle_collapsed"].as_bool(),
        theme: v["theme"].as_str().map(String::from),
        group_by: v["group_by"].as_str().map(String::from),
        mouse_enabled: v["mouse_enabled"].as_bool(),
        main_desk: v["main_desk"].as_str().map(String::from),
        ascii_borders: v["ascii_borders"].as_bool(),
        reduce_motion: v["reduce_motion"].as_bool(),
    }
}

pub fn save_to(path: &Path, prefs: &SavedPrefs) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let body = json!({
        "dock_cols": prefs.dock_cols,
        "split_pct": prefs.split_pct,
        "dock_idle_collapsed": prefs.dock_idle_collapsed,
        "theme": prefs.theme,
        "group_by": prefs.group_by,
        "mouse_enabled": prefs.mouse_enabled,
        "main_desk": prefs.main_desk,
        "ascii_borders": prefs.ascii_borders,
        "reduce_motion": prefs.reduce_motion,
    });
    if let Ok(text) = serde_json::to_string_pretty(&body) {
        let _ = std::fs::write(path, text);
    }
}

pub fn load() -> SavedPrefs {
    default_path().map_or_else(SavedPrefs::default, |p| load_from(&p))
}

pub fn save(prefs: &SavedPrefs) {
    if let Some(p) = default_path() {
        save_to(&p, prefs);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_and_loads_preferences_cleanly() {
        let dir = std::env::temp_dir().join(format!("pmcp-tui-prefs-{}", std::process::id()));
        let file = dir.join("tui-layout.json");
        let prefs = SavedPrefs {
            dock_cols: Some(36),
            split_pct: Some(55),
            dock_idle_collapsed: Some(true),
            theme: Some("high-contrast".into()),
            group_by: Some("team".into()),
            mouse_enabled: Some(false),
            main_desk: Some("orch-1".into()),
            ascii_borders: Some(true),
            reduce_motion: Some(true),
        };
        save_to(&file, &prefs);
        assert_eq!(load_from(&file), prefs);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
