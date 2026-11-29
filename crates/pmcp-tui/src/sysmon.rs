use std::collections::{HashMap, VecDeque};

#[derive(Clone, Debug, Default)]
pub struct AgentProcStats {
    pub id: String,
    pub name: String,
    pub pid: u32,
    pub rss_mb: u64,
    pub child_count: usize,
}

#[derive(Clone, Debug, Default)]
pub struct SystemSnapshot {
    pub cpu_pct: u8,
    pub mem_used_mb: u64,
    pub mem_total_mb: u64,
    pub cgroup_used_mb: Option<u64>,
    pub cgroup_limit_mb: Option<u64>,
    pub agents: Vec<AgentProcStats>,
}

#[derive(Default)]
pub struct SparklineHistory {
    pub cpu: VecDeque<u8>,
    pub mem: VecDeque<u8>,
}

fn pct_u8(used: u64, total: u64) -> u8 {
    used.saturating_mul(100)
        .checked_div(total)
        .map(|p| p.min(100) as u8)
        .unwrap_or(0)
}

impl SparklineHistory {
    pub fn push(&mut self, snap: &SystemSnapshot) {
        push_cap(&mut self.cpu, snap.cpu_pct);
        push_cap(&mut self.mem, pct_u8(snap.mem_used_mb, snap.mem_total_mb));
    }
}

fn push_cap(q: &mut VecDeque<u8>, val: u8) {
    if q.len() >= 30 {
        q.pop_front();
    }
    q.push_back(val);
}

pub fn sparkline(values: &VecDeque<u8>) -> String {
    const BARS: &[char; 8] = &['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];
    values
        .iter()
        .map(|&v| BARS[((v.min(100) as usize) * 7) / 100])
        .collect()
}

pub fn alert_label(pct: u8) -> &'static str {
    if pct >= 80 {
        "HIGH"
    } else if pct >= 60 {
        "WARN"
    } else {
        "OK"
    }
}

pub fn parse_meminfo(raw: &str) -> (u64, u64) {
    let mut total_kb = 0u64;
    let mut avail_kb = 0u64;
    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix("MemTotal:") {
            total_kb = rest
                .split_whitespace()
                .next()
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
        } else if let Some(rest) = line.strip_prefix("MemAvailable:") {
            avail_kb = rest
                .split_whitespace()
                .next()
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
        }
    }
    let used_mb = total_kb.saturating_sub(avail_kb) / 1024;
    let total_mb = total_kb / 1024;
    (used_mb, total_mb)
}

#[cfg(target_os = "linux")]
fn read_cpu_pct() -> u8 {
    static PREV: std::sync::Mutex<Option<(u64, u64)>> = std::sync::Mutex::new(None);
    let Ok(stat) = std::fs::read_to_string("/proc/stat") else {
        return 0;
    };
    let Some(first) = stat.lines().next() else {
        return 0;
    };
    let nums: Vec<u64> = first
        .split_whitespace()
        .skip(1)
        .filter_map(|s| s.parse::<u64>().ok())
        .collect();
    if nums.len() < 4 {
        return 0;
    }
    let idle = nums[3].saturating_add(*nums.get(4).unwrap_or(&0));
    let total: u64 = nums.iter().sum();
    let mut guard = PREV.lock().unwrap_or_else(|e| e.into_inner());
    let pct = match *guard {
        Some((pt, pi)) if total > pt => {
            let dt = total - pt;
            let di = idle.saturating_sub(pi);
            (((dt.saturating_sub(di)).saturating_mul(100)) / dt).min(100) as u8
        }
        _ => 0,
    };
    *guard = Some((total, idle));
    pct
}

#[cfg(target_os = "linux")]
fn pid_rss_kb(pid: u32) -> u64 {
    let Ok(status) = std::fs::read_to_string(format!("/proc/{pid}/status")) else {
        return 0;
    };
    for line in status.lines() {
        if let Some(rest) = line.strip_prefix("VmRSS:") {
            return rest
                .split_whitespace()
                .next()
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
        }
    }
    0
}

#[cfg(target_os = "linux")]
fn descendants(root: u32) -> Vec<u32> {
    let mut all = vec![root];
    let mut stack = vec![root];
    while let Some(pid) = stack.pop() {
        let Ok(tasks) = std::fs::read_dir(format!("/proc/{pid}/task")) else {
            continue;
        };
        for t in tasks.flatten() {
            let children_path = t.path().join("children");
            if let Ok(raw) = std::fs::read_to_string(children_path) {
                for tok in raw.split_whitespace() {
                    if let Ok(child) = tok.parse::<u32>()
                        && !all.contains(&child)
                    {
                        all.push(child);
                        stack.push(child);
                    }
                }
            }
        }
    }
    all
}

#[cfg(target_os = "linux")]
fn read_cgroup_mem() -> (Option<u64>, Option<u64>) {
    let Ok(cg) = std::fs::read_to_string("/proc/self/cgroup") else {
        return (None, None);
    };
    let rel = cg
        .lines()
        .find_map(|l| l.split(':').nth(2))
        .map(str::trim)
        .unwrap_or("");
    let base = if rel.is_empty() || rel == "/" {
        std::path::PathBuf::from("/sys/fs/cgroup")
    } else {
        std::path::PathBuf::from("/sys/fs/cgroup").join(rel.trim_start_matches('/'))
    };
    let used = std::fs::read_to_string(base.join("memory.current"))
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .map(|b| b / (1024 * 1024));
    let limit = std::fs::read_to_string(base.join("memory.max"))
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .map(|b| b / (1024 * 1024));
    (used, limit)
}

#[cfg(target_os = "linux")]
pub fn sample(agents: &[(String, String, u32)]) -> SystemSnapshot {
    let (mem_used_mb, mem_total_mb) = std::fs::read_to_string("/proc/meminfo")
        .map(|s| parse_meminfo(&s))
        .unwrap_or((0, 0));
    let (cgroup_used_mb, cgroup_limit_mb) = read_cgroup_mem();
    let mut rows = Vec::with_capacity(agents.len());
    let mut seen: HashMap<u32, u64> = HashMap::new();
    for (id, name, pid) in agents {
        let tree = descendants(*pid);
        let mut kb = 0u64;
        for p in &tree {
            kb += *seen.entry(*p).or_insert_with(|| pid_rss_kb(*p));
        }
        rows.push(AgentProcStats {
            id: id.clone(),
            name: name.clone(),
            pid: *pid,
            rss_mb: kb / 1024,
            child_count: tree.len().saturating_sub(1),
        });
    }
    rows.sort_by_key(|a| std::cmp::Reverse(a.rss_mb));
    SystemSnapshot {
        cpu_pct: read_cpu_pct(),
        mem_used_mb,
        mem_total_mb,
        cgroup_used_mb,
        cgroup_limit_mb,
        agents: rows,
    }
}

#[cfg(not(target_os = "linux"))]
pub fn sample(agents: &[(String, String, u32)]) -> SystemSnapshot {
    let rows = agents
        .iter()
        .map(|(id, name, pid)| AgentProcStats {
            id: id.clone(),
            name: name.clone(),
            pid: *pid,
            rss_mb: 0,
            child_count: 0,
        })
        .collect();
    SystemSnapshot {
        agents: rows,
        ..Default::default()
    }
}

pub fn render_lines(
    snap: Option<&SystemSnapshot>,
    hist: &SparklineHistory,
    selected: usize,
) -> Vec<String> {
    let Some(s) = snap else {
        return vec![
            "SYSTEM & FLEET MONITOR (sampling /proc...)".into(),
            "Esc, q or F2 returns.".into(),
        ];
    };
    let mem_pct = pct_u8(s.mem_used_mb, s.mem_total_mb);
    let mut lines = vec![
        "SYSTEM & FLEET MONITOR (F2 / Ctrl-g i | Up/Down select | Enter focus | q close)".into(),
        format!(
            "Host CPU : {:>3}% [{}]  {}",
            s.cpu_pct,
            alert_label(s.cpu_pct),
            sparkline(&hist.cpu)
        ),
        format!(
            "Host RAM : {:.1}/{:.1} GiB ({mem_pct}%) [{}]  {}",
            s.mem_used_mb as f64 / 1024.0,
            s.mem_total_mb as f64 / 1024.0,
            alert_label(mem_pct),
            sparkline(&hist.mem)
        ),
    ];
    if let Some(cu) = s.cgroup_used_mb {
        let lim = s
            .cgroup_limit_mb
            .map(|m| format!("{:.1} GiB", m as f64 / 1024.0))
            .unwrap_or_else(|| "max".into());
        lines.push(format!("Cgroup   : {:.1} GiB / {lim}", cu as f64 / 1024.0));
    }
    lines.push(String::new());
    lines.push("AGENTS (PID | children | total RSS):".into());
    for (i, a) in s.agents.iter().enumerate() {
        let mark = if i == selected { ">" } else { " " };
        lines.push(format!(
            "{mark} {:<24} pid {:<7} children {:<3} {:>5} MiB",
            a.name, a.pid, a.child_count, a.rss_mb
        ));
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_meminfo_and_renders_sparkline_and_alerts() {
        let raw = "MemTotal:       16384000 kB\nMemFree:         2000000 kB\nMemAvailable:    8192000 kB\n";
        let (used, total) = parse_meminfo(raw);
        assert_eq!(used, 8000);
        assert_eq!(total, 16000);
        assert_eq!(alert_label(45), "OK");
        assert_eq!(alert_label(65), "WARN");
        assert_eq!(alert_label(85), "HIGH");
        let q = VecDeque::from(vec![0, 50, 100]);
        assert_eq!(sparkline(&q), "▁▄█");
    }
}
