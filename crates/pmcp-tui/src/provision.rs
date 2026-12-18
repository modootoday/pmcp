use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

// Turns what the spawn form holds into one launch: where it runs, with which argv and labels.
// Kept free of I/O so every runtime's launch rule is tested without a host.

pub const RUNTIMES: &[&str] = &["agy", "claude", "codex", "gemini", "shell"];
pub const ROLES: &[&str] = &["worker", "verifier", "orchestrator"];
pub const MEMORY_CHOICES_MB: &[u32] = &[0, 2048, 4096, 8192];

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Isolation {
    /// A linked worktree named after the desk, on a new branch.
    Worktree,
    /// A directory that exists; empty means the project root.
    Existing(String),
    /// A fresh directory under the system temp directory.
    Scratch,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SpawnSpec {
    pub name: String,
    pub runtime: String,
    pub isolation: Isolation,
    pub model: Option<String>,
    pub role: String,
    pub group: Option<String>,
    pub memory_mb: u32,
    pub init_task: Option<String>,
    pub preset: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Workdir {
    /// The runtime makes and enters its own worktree; the launch stays in the project root.
    ProviderWorktree,
    /// The VCS adapter makes the worktree first and the launch runs inside it.
    AdapterWorktree,
    Existing(PathBuf),
    Scratch,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LaunchPlan {
    pub name: String,
    pub runtime: String,
    pub workdir: Workdir,
    pub argv: Vec<String>,
    pub profile: Option<String>,
    pub labels: BTreeMap<String, String>,
}

/// A desk name is also a branch suffix and a flag value, so it never starts with a dash.
pub fn valid_name(name: &str) -> bool {
    let mut chars = name.chars();
    let first_ok = chars
        .next()
        .is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit());
    first_ok
        && name.len() <= 48
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '-' | '_' | '.'))
}

fn valid_label(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '/'))
}

// Runtimes that make their own worktree: launched elsewhere, their history splits per worktree.
fn enters_own_worktree(runtime: &str) -> bool {
    runtime == "claude"
}

fn takes_model(runtime: &str) -> bool {
    matches!(runtime, "claude" | "codex" | "gemini" | "agy")
}

// A first prompt is passed as an argument at launch; nothing is ever typed into the session.
fn takes_first_prompt(runtime: &str) -> bool {
    matches!(runtime, "claude" | "codex" | "agy")
}

fn runtime_argv(spec: &SpawnSpec, shell: &str) -> Vec<String> {
    let mut argv = match spec.runtime.as_str() {
        "shell" => vec![shell.to_string()],
        other => vec![other.to_string()],
    };
    if spec.runtime == "claude" {
        argv.extend(["-n".to_string(), spec.name.clone()]);
        if spec.isolation == Isolation::Worktree {
            argv.extend(["-w".to_string(), spec.name.clone()]);
        }
    }
    if let Some(model) = &spec.model {
        argv.extend(["--model".to_string(), model.clone()]);
    }
    // The host reads the session through its own terminal, which the alternate screen hides.
    if spec.runtime == "codex" {
        argv.push("--no-alt-screen".to_string());
    }
    if let Some(task) = &spec.init_task {
        if spec.runtime == "agy" {
            argv.extend(["--prompt-interactive".to_string(), task.clone()]);
        } else {
            argv.push(task.clone());
        }
    }
    argv
}

fn capped(argv: Vec<String>, memory_mb: u32) -> Vec<String> {
    if memory_mb == 0 {
        return argv;
    }
    let mut out: Vec<String> = [
        "systemd-run",
        "--user",
        "--scope",
        "--quiet",
        "--collect",
        "-p",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    out.push(format!("MemoryMax={memory_mb}M"));
    out.extend([
        "-p".to_string(),
        "MemorySwapMax=0".to_string(),
        "--".to_string(),
    ]);
    out.extend(argv);
    out
}

pub fn plan(
    spec: &SpawnSpec,
    project_root: &Path,
    shell: &str,
    host_labels: &BTreeMap<String, String>,
) -> Result<LaunchPlan, String> {
    if !valid_name(&spec.name) {
        return Err(
            "Name: lowercase letters, digits, - _ . (48 at most), not starting with a mark".into(),
        );
    }
    if !RUNTIMES.contains(&spec.runtime.as_str()) {
        return Err(format!(
            "Runtime {} is not one this workspace starts",
            spec.runtime
        ));
    }
    if !ROLES.contains(&spec.role.as_str()) {
        return Err(format!("Role {} is not known", spec.role));
    }
    if spec.group.as_deref().is_some_and(|g| !valid_label(g)) {
        return Err("Group: letters, digits and - _ . / only".into());
    }
    if spec.model.as_deref().is_some_and(|m| !valid_label(m)) {
        return Err("Model: letters, digits and - _ . / only".into());
    }
    if spec.model.is_some() && !takes_model(&spec.runtime) {
        return Err(format!(
            "{} takes no model here; leave Model empty",
            spec.runtime
        ));
    }
    if spec.init_task.is_some() && !takes_first_prompt(&spec.runtime) {
        return Err(format!(
            "{} takes no first prompt at launch; leave Init task empty",
            spec.runtime
        ));
    }
    if spec
        .init_task
        .as_deref()
        .is_some_and(|t| t.starts_with('-'))
    {
        return Err("Init task: start with a word; a leading dash would be read as a flag".into());
    }
    let workdir = match &spec.isolation {
        Isolation::Worktree if enters_own_worktree(&spec.runtime) => Workdir::ProviderWorktree,
        Isolation::Worktree => Workdir::AdapterWorktree,
        Isolation::Existing(path) if path.trim().is_empty() => {
            Workdir::Existing(project_root.to_path_buf())
        }
        Isolation::Existing(path) => Workdir::Existing(project_root.join(path.trim())),
        Isolation::Scratch => Workdir::Scratch,
    };
    let mut labels = host_labels.clone();
    labels.insert("pmcp.role".into(), spec.role.clone());
    if let Some(group) = &spec.group {
        labels.insert("pmcp.group".into(), group.clone());
    }
    if let Some(preset) = &spec.preset {
        labels.insert("pmcp.preset".into(), preset.clone());
    }
    let profile = (spec.runtime != "shell").then(|| spec.runtime.clone());
    Ok(LaunchPlan {
        name: spec.name.clone(),
        runtime: spec.runtime.clone(),
        workdir,
        argv: capped(runtime_argv(spec, shell), spec.memory_mb),
        profile,
        labels,
    })
}

/// One line for the form: what Enter will do, in order.
pub fn preview(plan: &LaunchPlan) -> String {
    let place = match &plan.workdir {
        Workdir::ProviderWorktree => format!("{} makes worktree {}", plan.runtime, plan.name),
        Workdir::AdapterWorktree => format!("worktree {} from the mainline", plan.name),
        Workdir::Existing(path) => format!("in {}", path.display()),
        Workdir::Scratch => "in a new scratch directory".to_string(),
    };
    let cap = plan
        .argv
        .iter()
        .find_map(|a| a.strip_prefix("MemoryMax="))
        .map_or(String::new(), |m| format!(" -> memory cap {m}"));
    format!("{place}{cap} -> spawn -> attach OBSERVE")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(runtime: &str, isolation: Isolation) -> SpawnSpec {
        SpawnSpec {
            name: "audit".into(),
            runtime: runtime.into(),
            isolation,
            model: None,
            role: "worker".into(),
            group: None,
            memory_mb: 0,
            init_task: None,
            preset: None,
        }
    }

    fn planned(spec: &SpawnSpec) -> Result<LaunchPlan, String> {
        plan(spec, Path::new("/repo"), "/bin/sh", &BTreeMap::new())
    }

    #[test]
    fn claude_enters_its_own_worktree_from_the_project_root() {
        let p = planned(&spec("claude", Isolation::Worktree)).unwrap();
        assert_eq!(p.workdir, Workdir::ProviderWorktree);
        assert_eq!(p.argv, ["claude", "-n", "audit", "-w", "audit"]);
    }

    #[test]
    fn a_runtime_without_a_worktree_flag_is_launched_inside_the_adapter_worktree() {
        for runtime in ["agy", "codex", "gemini", "shell"] {
            let p = planned(&spec(runtime, Isolation::Worktree)).unwrap();
            assert_eq!(p.workdir, Workdir::AdapterWorktree, "{runtime}");
            assert!(!p.argv.contains(&"-w".to_string()), "{runtime}");
        }
    }

    #[test]
    fn claude_in_an_existing_directory_is_named_but_makes_no_worktree() {
        let p = planned(&spec("claude", Isolation::Existing("apps/a".into()))).unwrap();
        assert_eq!(p.workdir, Workdir::Existing(PathBuf::from("/repo/apps/a")));
        assert_eq!(p.argv, ["claude", "-n", "audit"]);
    }

    #[test]
    fn an_empty_existing_path_is_the_project_root() {
        let p = planned(&spec("codex", Isolation::Existing("  ".into()))).unwrap();
        assert_eq!(p.workdir, Workdir::Existing(PathBuf::from("/repo")));
    }

    #[test]
    fn a_memory_cap_wraps_the_runtime_and_keeps_its_profile() {
        let mut s = spec("codex", Isolation::Scratch);
        s.memory_mb = 4096;
        let p = planned(&s).unwrap();
        assert_eq!(p.argv[0], "systemd-run");
        assert!(p.argv.contains(&"MemoryMax=4096M".to_string()));
        assert!(p.argv.contains(&"MemorySwapMax=0".to_string()));
        assert_eq!(p.argv[p.argv.len() - 2..], ["codex", "--no-alt-screen"]);
        assert_eq!(p.profile.as_deref(), Some("codex"));
        assert!(preview(&p).contains("memory cap 4096M"));
    }

    #[test]
    fn the_first_prompt_is_a_launch_argument_only_where_the_runtime_takes_one() {
        let mut s = spec("claude", Isolation::Worktree);
        s.init_task = Some("read the plan".into());
        assert_eq!(planned(&s).unwrap().argv.last().unwrap(), "read the plan");
        s.runtime = "agy".into();
        s.model = Some("fast".into());
        assert_eq!(
            planned(&s).unwrap().argv,
            [
                "agy",
                "--model",
                "fast",
                "--prompt-interactive",
                "read the plan"
            ]
        );
        s.model = None;
        s.runtime = "shell".into();
        assert!(planned(&s).is_err());
    }

    #[test]
    fn role_group_and_preset_become_labels_beside_the_host_labels() {
        let mut s = spec("gemini", Isolation::Scratch);
        s.role = "verifier".into();
        s.group = Some("billing".into());
        s.preset = Some("readonly".into());
        let host = BTreeMap::from([("pmcp.host".to_string(), "one".to_string())]);
        let p = plan(&s, Path::new("/repo"), "/bin/sh", &host).unwrap();
        assert_eq!(p.labels["pmcp.host"], "one");
        assert_eq!(p.labels["pmcp.role"], "verifier");
        assert_eq!(p.labels["pmcp.group"], "billing");
        assert_eq!(p.labels["pmcp.preset"], "readonly");
    }

    #[test]
    fn a_name_that_could_be_read_as_a_flag_or_a_path_is_refused() {
        for name in ["", "-w", "../up", "Has Space", "UPPER", &"a".repeat(49)] {
            let mut s = spec("claude", Isolation::Worktree);
            s.name = name.to_string();
            assert!(planned(&s).is_err(), "{name}");
        }
    }

    #[test]
    fn a_model_is_refused_for_a_runtime_with_no_model_flag_and_for_odd_characters() {
        let mut s = spec("shell", Isolation::Scratch);
        s.model = Some("fast".into());
        assert!(planned(&s).is_err());
        s.runtime = "agy".into();
        assert_eq!(planned(&s).unwrap().argv, ["agy", "--model", "fast"]);
        s.runtime = "codex".into();
        assert_eq!(
            planned(&s).unwrap().argv,
            ["codex", "--model", "fast", "--no-alt-screen"]
        );
        s.model = Some("--dangerous x".into());
        assert!(planned(&s).is_err());
    }

    #[test]
    fn the_shell_runtime_runs_the_given_shell_with_no_profile() {
        let p = planned(&spec("shell", Isolation::Scratch)).unwrap();
        assert_eq!(p.argv, ["/bin/sh"]);
        assert_eq!(p.profile, None);
    }
}
