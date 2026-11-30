use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

// The few version-control steps the workspace takes, behind one trait so another backend can
// take the place of git without the spawn form or the lifecycle menu changing.
pub trait VcsAdapter: Send + Sync {
    /// Makes a linked worktree for the desk and returns where it is.
    fn create_worktree(&self, project_root: &Path, alias: &str) -> Result<PathBuf, String>;
    /// Paths with uncommitted or untracked changes; empty means nothing would be lost.
    fn uncommitted(&self, dir: &Path) -> Result<Vec<String>, String>;
    /// Removes a worktree that holds no uncommitted change, then its branch when merged.
    fn remove_worktree(&self, project_root: &Path, dir: &Path) -> Result<String, String>;
}

pub struct GitAdapter {
    /// The pmcp CLI, which knows the project's worktree directory, branch prefix and bootstrap.
    pub pmcp: PathBuf,
}

fn run(mut cmd: Command, what: &str) -> Result<String, String> {
    let out = cmd
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("{what}: {e}"))?;
    if out.status.success() {
        return Ok(String::from_utf8_lossy(&out.stdout).into_owned());
    }
    let err = String::from_utf8_lossy(&out.stderr);
    let said = err
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .unwrap_or("");
    Err(format!("{what}: {}", said.trim()))
}

fn git(dir: &Path, args: &[&str]) -> Command {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(dir).args(args);
    cmd
}

/// The path lines of a porcelain status, as the lifecycle menu shows them.
pub fn porcelain_paths(status: &str) -> Vec<String> {
    status
        .lines()
        .filter(|l| l.len() > 3)
        .map(|l| l[3..].to_string())
        .collect()
}

impl VcsAdapter for GitAdapter {
    fn create_worktree(&self, project_root: &Path, alias: &str) -> Result<PathBuf, String> {
        let mut cmd = Command::new(&self.pmcp);
        cmd.args(["git", "worktree", "create", alias])
            .current_dir(project_root);
        let printed = run(cmd, "worktree create")?;
        let path = printed
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .map(|l| PathBuf::from(l.trim()))
            .ok_or("worktree create: no path printed")?;
        match path.is_dir() {
            true => Ok(path),
            false => Err(format!(
                "worktree create: {} is not a directory",
                path.display()
            )),
        }
    }

    fn uncommitted(&self, dir: &Path) -> Result<Vec<String>, String> {
        let status = run(git(dir, &["status", "--porcelain"]), "status")?;
        Ok(porcelain_paths(&status))
    }

    // No force anywhere: git itself refuses a worktree with changes and an unmerged branch.
    fn remove_worktree(&self, project_root: &Path, dir: &Path) -> Result<String, String> {
        let changed = self.uncommitted(dir)?;
        if !changed.is_empty() {
            return Err(format!(
                "{} uncommitted path(s) in {}; commit or discard them first",
                changed.len(),
                dir.display()
            ));
        }
        let branch = run(git(dir, &["rev-parse", "--abbrev-ref", "HEAD"]), "branch")?
            .trim()
            .to_string();
        let target = dir.to_string_lossy().into_owned();
        run(
            git(project_root, &["worktree", "remove", &target]),
            "worktree remove",
        )?;
        if branch.is_empty() || branch == "HEAD" {
            return Ok("worktree removed".into());
        }
        match run(
            git(project_root, &["branch", "-d", &branch]),
            "branch delete",
        ) {
            Ok(_) => Ok(format!("worktree and branch {branch} removed")),
            Err(_) => Ok(format!(
                "worktree removed; branch {branch} kept (not merged)"
            )),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sh(dir: &Path, args: &[&str]) {
        let ok = git(dir, args)
            .env("GIT_AUTHOR_NAME", "t")
            .env("GIT_AUTHOR_EMAIL", "t@example.invalid")
            .env("GIT_COMMITTER_NAME", "t")
            .env("GIT_COMMITTER_EMAIL", "t@example.invalid")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success());
        assert!(ok, "git {args:?}");
    }

    fn repo(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("pmcp-tui-vcs-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        sh(&root, &["init", "-q", "-b", "main"]);
        std::fs::write(root.join("a.txt"), "a\n").unwrap();
        sh(&root, &["add", "a.txt"]);
        sh(&root, &["commit", "-q", "-m", "first"]);
        root
    }

    fn adapter() -> GitAdapter {
        GitAdapter {
            pmcp: PathBuf::from("pmcp-not-used-in-these-tests"),
        }
    }

    #[test]
    fn porcelain_lines_give_their_paths() {
        assert_eq!(
            porcelain_paths(" M src/a.rs\n?? new file.txt\n"),
            ["src/a.rs", "new file.txt"]
        );
        assert!(porcelain_paths("").is_empty());
    }

    #[test]
    fn a_worktree_with_changes_is_kept_and_a_clean_one_goes_with_its_merged_branch() {
        let root = repo("remove");
        let desk = root.join("desks/one");
        let desk_arg = desk.to_string_lossy().into_owned();
        sh(
            &root,
            &["worktree", "add", "-q", "-b", "desk/one", &desk_arg, "main"],
        );
        std::fs::write(desk.join("wip.txt"), "wip\n").unwrap();
        let git_adapter = adapter();
        assert_eq!(git_adapter.uncommitted(&desk).unwrap(), ["wip.txt"]);
        let refused = git_adapter.remove_worktree(&root, &desk).unwrap_err();
        assert!(refused.contains("1 uncommitted"), "{refused}");
        assert!(desk.is_dir());
        std::fs::remove_file(desk.join("wip.txt")).unwrap();
        let done = git_adapter.remove_worktree(&root, &desk).unwrap();
        assert_eq!(done, "worktree and branch desk/one removed");
        assert!(!desk.exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn an_unmerged_branch_outlives_its_removed_worktree() {
        let root = repo("unmerged");
        let desk = root.join("desks/two");
        let desk_arg = desk.to_string_lossy().into_owned();
        sh(
            &root,
            &["worktree", "add", "-q", "-b", "desk/two", &desk_arg, "main"],
        );
        std::fs::write(desk.join("b.txt"), "b\n").unwrap();
        sh(&desk, &["add", "b.txt"]);
        sh(&desk, &["commit", "-q", "-m", "second"]);
        let done = adapter().remove_worktree(&root, &desk).unwrap();
        assert_eq!(done, "worktree removed; branch desk/two kept (not merged)");
        let _ = std::fs::remove_dir_all(&root);
    }
}
