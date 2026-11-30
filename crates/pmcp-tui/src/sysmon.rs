use crate::state::{App, SessionInfo};
use crate::summary::{age_label, is_stalled, safe};
use crate::theme::{Glyphs, border_set, palette_with};
use ratatui::Frame;
use ratatui::layout::{Constraint, Direction, Layout, Rect};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, Borders, Paragraph};
use std::collections::{HashMap, VecDeque};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum SysmonSort {
    #[default]
    Rss,
    Cpu,
    Status,
}

impl SysmonSort {
    pub fn next(self) -> SysmonSort {
        match self {
            SysmonSort::Rss => SysmonSort::Cpu,
            SysmonSort::Cpu => SysmonSort::Status,
            SysmonSort::Status => SysmonSort::Rss,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            SysmonSort::Rss => "RSS",
            SysmonSort::Cpu => "CPU",
            SysmonSort::Status => "STATUS",
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct AgentProcStats {
    pub id: String,
    pub name: String,
    pub pid: u32,
    pub rss_mb: u64,
    pub child_count: usize,
    pub cpu_pct: u8,
}

#[derive(Clone, Debug, Default)]
pub struct SystemSnapshot {
    pub cpu_pct: u8,
    pub mem_used_mb: u64,
    pub mem_total_mb: u64,
    pub swap_used_mb: u64,
    pub swap_total_mb: u64,
    pub load_avg: (f32, f32, f32),
    pub cgroup_used_mb: Option<u64>,
    pub cgroup_limit_mb: Option<u64>,
    pub agents: Vec<AgentProcStats>,
}

#[derive(Default)]
pub struct SparklineHistory {
    pub cpu: VecDeque<u8>,
    pub mem: VecDeque<u8>,
}

pub fn pct_u8(used: u64, total: u64) -> u8 {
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
    braille_sparkline(values, false)
}

pub fn braille_sparkline(values: &VecDeque<u8>, ascii: bool) -> String {
    const BRAILLE: &[char; 8] = &['⠁', '⠃', '⠇', '⠏', '⠟', '⠿', '⡿', '⣿'];
    const ASCII: &[char; 8] = &['_', '.', '-', ':', '=', '+', '*', '#'];
    let bars = if ascii { ASCII } else { BRAILLE };
    values
        .iter()
        .map(|&v| bars[((v.min(100) as usize) * 7) / 100])
        .collect()
}

pub fn block_sparkline(values: &VecDeque<u8>, glyphs: &Glyphs) -> String {
    values
        .iter()
        .map(|&v| glyphs.spark[((v.min(100) as usize) * 7) / 100])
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
    parse_meminfo_full(raw).0
}

pub fn parse_meminfo_full(raw: &str) -> ((u64, u64), (u64, u64)) {
    let mut total_kb = 0u64;
    let mut avail_kb = 0u64;
    let mut swap_total_kb = 0u64;
    let mut swap_free_kb = 0u64;
    for line in raw.lines() {
        let take = |prefix: &str| -> Option<u64> {
            line.strip_prefix(prefix)
                .and_then(|rest| rest.split_whitespace().next())
                .and_then(|s| s.parse::<u64>().ok())
        };
        if let Some(n) = take("MemTotal:") {
            total_kb = n;
        } else if let Some(n) = take("MemAvailable:") {
            avail_kb = n;
        } else if let Some(n) = take("SwapTotal:") {
            swap_total_kb = n;
        } else if let Some(n) = take("SwapFree:") {
            swap_free_kb = n;
        }
    }
    let used_mb = total_kb.saturating_sub(avail_kb) / 1024;
    let total_mb = total_kb / 1024;
    let swap_used_mb = swap_total_kb.saturating_sub(swap_free_kb) / 1024;
    let swap_total_mb = swap_total_kb / 1024;
    ((used_mb, total_mb), (swap_used_mb, swap_total_mb))
}

#[cfg(target_os = "linux")]
fn read_load_avg() -> (f32, f32, f32) {
    let Ok(raw) = std::fs::read_to_string("/proc/loadavg") else {
        return (0.0, 0.0, 0.0);
    };
    let mut parts = raw.split_whitespace();
    let a = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0.0);
    let b = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0.0);
    let c = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0.0);
    (a, b, c)
}

#[cfg(target_os = "linux")]
fn read_cpu_pct() -> (u8, u64) {
    static PREV: std::sync::Mutex<Option<(u64, u64)>> = std::sync::Mutex::new(None);
    let Ok(stat) = std::fs::read_to_string("/proc/stat") else {
        return (0, 0);
    };
    let Some(first) = stat.lines().next() else {
        return (0, 0);
    };
    let nums: Vec<u64> = first
        .split_whitespace()
        .skip(1)
        .filter_map(|s| s.parse::<u64>().ok())
        .collect();
    if nums.len() < 4 {
        return (0, 0);
    }
    let idle = nums[3].saturating_add(*nums.get(4).unwrap_or(&0));
    let total: u64 = nums.iter().sum();
    let mut guard = PREV.lock().unwrap_or_else(|e| e.into_inner());
    let (pct, dt) = match *guard {
        Some((pt, pi)) if total > pt => {
            let dt = total - pt;
            let di = idle.saturating_sub(pi);
            (
                (((dt.saturating_sub(di)).saturating_mul(100)) / dt).min(100) as u8,
                dt,
            )
        }
        _ => (0, 0),
    };
    *guard = Some((total, idle));
    (pct, dt)
}

#[cfg(target_os = "linux")]
fn pid_jiffies(pid: u32) -> u64 {
    let Ok(raw) = std::fs::read_to_string(format!("/proc/{pid}/stat")) else {
        return 0;
    };
    let Some(pos) = raw.rfind(')') else {
        return 0;
    };
    let fields: Vec<&str> = raw[pos + 1..].split_whitespace().collect();
    let utime = fields
        .get(11)
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    let stime = fields
        .get(12)
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    utime.saturating_add(stime)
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
    static PREV_PROCS: std::sync::Mutex<Option<HashMap<u32, u64>>> = std::sync::Mutex::new(None);
    let ((mem_used_mb, mem_total_mb), (swap_used_mb, swap_total_mb)) =
        std::fs::read_to_string("/proc/meminfo")
            .map(|s| parse_meminfo_full(&s))
            .unwrap_or(((0, 0), (0, 0)));
    let (cgroup_used_mb, cgroup_limit_mb) = read_cgroup_mem();
    let (cpu_pct, cpu_dt) = read_cpu_pct();
    let mut rows = Vec::with_capacity(agents.len());
    let mut seen_rss: HashMap<u32, u64> = HashMap::new();
    let mut next_jiffies: HashMap<u32, u64> = HashMap::new();
    let mut prev_guard = PREV_PROCS.lock().unwrap_or_else(|e| e.into_inner());
    for (id, name, pid) in agents {
        let tree = descendants(*pid);
        let mut kb = 0u64;
        let mut proc_jiffies = 0u64;
        for p in &tree {
            kb += *seen_rss.entry(*p).or_insert_with(|| pid_rss_kb(*p));
            proc_jiffies = proc_jiffies.saturating_add(pid_jiffies(*p));
        }
        next_jiffies.insert(*pid, proc_jiffies);
        let agent_cpu = match (prev_guard.as_ref().and_then(|m| m.get(pid)), cpu_dt) {
            (Some(&prev), dt) if dt > 0 && proc_jiffies >= prev => {
                (((proc_jiffies - prev).saturating_mul(100)) / dt).min(100) as u8
            }
            _ => 0,
        };
        rows.push(AgentProcStats {
            id: id.clone(),
            name: name.clone(),
            pid: *pid,
            rss_mb: kb / 1024,
            child_count: tree.len().saturating_sub(1),
            cpu_pct: agent_cpu,
        });
    }
    *prev_guard = Some(next_jiffies);
    rows.sort_by_key(|a| std::cmp::Reverse(a.rss_mb));
    SystemSnapshot {
        cpu_pct,
        mem_used_mb,
        mem_total_mb,
        swap_used_mb,
        swap_total_mb,
        load_avg: read_load_avg(),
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
            cpu_pct: 0,
        })
        .collect();
    SystemSnapshot {
        agents: rows,
        ..Default::default()
    }
}

fn status_rank(session: Option<&SessionInfo>) -> u8 {
    match session {
        None => 4,
        Some(s) if !s.alive => 5,
        Some(s) if s.status == "dialog" => 0,
        Some(s) if is_stalled(s) => 1,
        Some(s) if matches!(s.status.as_str(), "busy" | "starting" | "working") => 2,
        Some(_) => 3,
    }
}

pub fn sorted_agents(
    snap: &SystemSnapshot,
    sessions: &[SessionInfo],
    sort: SysmonSort,
) -> Vec<AgentProcStats> {
    let mut rows = snap.agents.clone();
    match sort {
        SysmonSort::Rss => rows.sort_by_key(|a| std::cmp::Reverse(a.rss_mb)),
        SysmonSort::Cpu => rows.sort_by_key(|a| std::cmp::Reverse((a.cpu_pct, a.rss_mb))),
        SysmonSort::Status => rows.sort_by_key(|a| {
            let s = sessions.iter().find(|row| row.id == a.id);
            (status_rank(s), std::cmp::Reverse(a.rss_mb))
        }),
    }
    rows
}

fn gauge_bar(pct: u8, width: usize, ascii: bool) -> String {
    let w = width.max(4);
    let filled = ((pct.min(100) as usize) * w) / 100;
    let (full, empty) = if ascii { ('#', '-') } else { ('█', '·') };
    format!(
        "[{}{}] {:>3}%",
        full.to_string().repeat(filled),
        empty.to_string().repeat(w.saturating_sub(filled)),
        pct.min(100)
    )
}

pub fn draw_sysmon(frame: &mut Frame, app: &App, area: Rect, now_ms: u64) {
    let pal = palette_with(app.theme, app.no_color);
    let g = Glyphs::for_ascii(app.ascii_borders);
    let bset = border_set(false, app.ascii_borders);

    let rows = Layout::default()
        .direction(Direction::Vertical)
        .constraints([Constraint::Length(7), Constraint::Min(6)])
        .split(area);
    let top_cols = Layout::default()
        .direction(Direction::Horizontal)
        .constraints([
            Constraint::Ratio(1, 3),
            Constraint::Ratio(1, 3),
            Constraint::Ratio(1, 3),
        ])
        .split(rows[0]);

    let Some(s) = &app.sysmon else {
        let wait_block = Block::default()
            .borders(Borders::ALL)
            .border_set(bset)
            .border_style(pal.border)
            .title(Span::styled(" SYSTEM & FLEET MONITOR ", pal.header));
        frame.render_widget(
            Paragraph::new("Sampling /proc host telemetry... (Esc, q, or F2 closes)")
                .block(wait_block),
            area,
        );
        return;
    };

    let cpu_spark = if app.reduce_motion {
        gauge_bar(s.cpu_pct, 14, app.ascii_borders)
    } else {
        braille_sparkline(&app.sysmon_history.cpu, app.ascii_borders)
    };
    let cpu_alert = alert_label(s.cpu_pct);
    let cpu_card = Block::default()
        .borders(Borders::ALL)
        .border_set(bset)
        .border_style(if s.cpu_pct >= 80 { pal.stall } else { pal.busy })
        .title(Span::styled(" HOST CPU ", pal.header));
    let cpu_lines = vec![
        Line::from(vec![
            Span::styled(format!(" {:>3}% ", s.cpu_pct), pal.header),
            Span::styled(
                format!("[{cpu_alert}]"),
                if s.cpu_pct >= 60 {
                    pal.dialog
                } else {
                    pal.idle
                },
            ),
        ]),
        Line::from(format!(" {cpu_spark}")),
        Line::from(Span::styled(
            format!(
                " load: {:.2} / {:.2} / {:.2}",
                s.load_avg.0, s.load_avg.1, s.load_avg.2
            ),
            pal.muted,
        )),
        Line::from(Span::styled(
            format!(" procs alive: {}", s.agents.len()),
            pal.muted,
        )),
    ];
    frame.render_widget(Paragraph::new(cpu_lines).block(cpu_card), top_cols[0]);

    let mem_pct = pct_u8(s.mem_used_mb, s.mem_total_mb);
    let mem_spark = if app.reduce_motion {
        gauge_bar(mem_pct, 14, app.ascii_borders)
    } else {
        braille_sparkline(&app.sysmon_history.mem, app.ascii_borders)
    };
    let ram_card = Block::default()
        .borders(Borders::ALL)
        .border_set(bset)
        .border_style(if mem_pct >= 80 { pal.stall } else { pal.idle })
        .title(Span::styled(" HOST RAM ", pal.header));
    let swap_line = if s.swap_total_mb > 0 {
        format!(
            " swap: {:.1}/{:.1} GiB",
            s.swap_used_mb as f64 / 1024.0,
            s.swap_total_mb as f64 / 1024.0
        )
    } else {
        " swap: none".to_string()
    };
    let ram_lines = vec![
        Line::from(vec![
            Span::styled(
                format!(
                    " {:.1}/{:.1} GiB ({mem_pct}%) ",
                    s.mem_used_mb as f64 / 1024.0,
                    s.mem_total_mb as f64 / 1024.0
                ),
                pal.header,
            ),
            Span::styled(
                format!("[{}]", alert_label(mem_pct)),
                if mem_pct >= 60 { pal.dialog } else { pal.idle },
            ),
        ]),
        Line::from(format!(" {mem_spark}")),
        Line::from(Span::styled(swap_line, pal.muted)),
        Line::from(Span::styled(" host memory headroom", pal.muted)),
    ];
    frame.render_widget(Paragraph::new(ram_lines).block(ram_card), top_cols[1]);

    let cg_pct = s
        .cgroup_limit_mb
        .and_then(|lim| s.cgroup_used_mb.map(|u| pct_u8(u, lim)))
        .unwrap_or(0);
    let cg_text = match (s.cgroup_used_mb, s.cgroup_limit_mb) {
        (Some(u), Some(l)) => format!(
            " slice: {:.1}/{:.1}G {}",
            u as f64 / 1024.0,
            l as f64 / 1024.0,
            gauge_bar(cg_pct, 8, app.ascii_borders)
        ),
        (Some(u), None) => format!(" slice: {:.1}G / max", u as f64 / 1024.0),
        _ => " slice: root cgroup".to_string(),
    };
    let dialogs = app
        .sessions
        .iter()
        .filter(|row| row.alive && row.status == "dialog")
        .count();
    let busy_n = app
        .sessions
        .iter()
        .filter(|row| row.alive && matches!(row.status.as_str(), "busy" | "starting" | "working"))
        .count();
    let err_n = usize::from(app.failure.is_some());
    let ev_card = Block::default()
        .borders(Borders::ALL)
        .border_set(bset)
        .border_style(pal.border)
        .title(Span::styled(" CGROUP & AUDIT (30m) ", pal.header));
    let recent = app
        .event_ticker
        .back()
        .map(|e| safe(e))
        .unwrap_or_else(|| "idle audit stream".into());
    let ev_lines = vec![
        Line::from(cg_text),
        Line::from(format!(
            " busy:{busy_n}  dialogs:{dialogs}  events:{}  err:{err_n}",
            app.event_ticker.len()
        )),
        Line::from(Span::styled(
            format!(" last: {}", recent.chars().take(34).collect::<String>()),
            pal.muted,
        )),
        Line::from(Span::styled(" [Esc/q/F2: close]  [s: sort]", pal.muted)),
    ];
    frame.render_widget(Paragraph::new(ev_lines).block(ev_card), top_cols[2]);

    let sorted = sorted_agents(s, &app.sessions, app.sysmon_sort);
    let sel = if sorted.is_empty() {
        0
    } else {
        app.sysmon_selected.min(sorted.len() - 1)
    };
    let title = format!(
        " AGENTS BY RESOURCE [sort: {} | s: cycle | {}/{}: select | Enter: jump] ",
        app.sysmon_sort.label(),
        g.arrow_up,
        g.arrow_down
    );
    let table_block = Block::default()
        .borders(Borders::ALL)
        .border_set(bset)
        .border_style(pal.border)
        .title(Span::styled(title, pal.header));
    let mut table_lines = vec![Line::from(Span::styled(
        format!(
            "  {:<15} {:<8} {:<10} {:<7} {:>5} {:>5} {:>8}  {:<12} {}",
            "DESK", "RUNTIME", "STATUS", "PID", "PROCS", "CPU%", "RSS", "GIT", "LAST ACTIVITY"
        ),
        pal.header,
    ))];
    for (idx, a) in sorted.iter().enumerate() {
        let info = app.sessions.iter().find(|row| row.id == a.id);
        let rt = info.map(|row| row.runtime.as_str()).unwrap_or("-");
        let (sym, st_txt, st_style) = match info {
            Some(row) if !row.alive => (g.dead, "DEAD", pal.dead),
            Some(row) if row.status == "dialog" => ("!", "DIALOG", pal.dialog),
            Some(row) if is_stalled(row) => ("!", "STALL", pal.stall),
            Some(row) if matches!(row.status.as_str(), "busy" | "starting" | "working") => {
                (g.busy, "BUSY", pal.busy)
            }
            _ => (g.idle, "IDLE", pal.idle),
        };
        let git = info.and_then(|row| row.git_pill.as_deref()).unwrap_or("-");
        let age = info
            .map(|row| age_label(row.state_since, now_ms))
            .filter(|v| !v.is_empty())
            .unwrap_or_default();
        let act = info
            .and_then(|row| row.last_activity.as_deref())
            .map(safe)
            .unwrap_or_default();
        let act_col = if age.is_empty() {
            act
        } else if act.is_empty() {
            age
        } else {
            format!("{age} {act}")
        };
        let mark = if idx == sel { g.focus_mark } else { " " };
        let name: String = safe(&a.name).chars().take(15).collect();
        let row_str = format!(
            "{mark} {name:<15} {:<8} {sym} {:<8} {:<7} {:>5} {:>4}% {:>6}M  {:<12} {}",
            rt.chars().take(8).collect::<String>(),
            st_txt,
            a.pid,
            a.child_count + 1,
            a.cpu_pct,
            a.rss_mb,
            git.chars().take(12).collect::<String>(),
            act_col.chars().take(36).collect::<String>()
        );
        let row_style = if idx == sel { pal.active_row } else { st_style };
        table_lines.push(Line::from(Span::styled(row_str, row_style)));
    }
    frame.render_widget(Paragraph::new(table_lines).block(table_block), rows[1]);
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
        "SYSTEM & FLEET MONITOR (F2 / Ctrl-g i | s sort | Up/Down select | Enter focus | q close)"
            .into(),
        format!(
            "Host CPU : {:>3}% [{}]  {}  load {:.2}/{:.2}/{:.2}",
            s.cpu_pct,
            alert_label(s.cpu_pct),
            sparkline(&hist.cpu),
            s.load_avg.0,
            s.load_avg.1,
            s.load_avg.2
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
    lines.push("AGENTS (PID | children | CPU% | total RSS):".into());
    for (i, a) in s.agents.iter().enumerate() {
        let mark = if i == selected { ">" } else { " " };
        lines.push(format!(
            "{mark} {:<24} pid {:<7} procs {:<3} {:>3}% {:>5} MiB",
            a.name,
            a.pid,
            a.child_count + 1,
            a.cpu_pct,
            a.rss_mb
        ));
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_meminfo_and_renders_sparkline_sort_and_alerts() {
        let raw = "MemTotal:       16384000 kB\nMemFree:         2000000 kB\nMemAvailable:    8192000 kB\nSwapTotal:       4096000 kB\nSwapFree:        3072000 kB\n";
        let ((used, total), (su, st)) = parse_meminfo_full(raw);
        assert_eq!((used, total, su, st), (8000, 16000, 1000, 4000));
        assert_eq!(alert_label(45), "OK");
        assert_eq!(alert_label(65), "WARN");
        assert_eq!(alert_label(85), "HIGH");
        let q = VecDeque::from(vec![0, 50, 100]);
        assert_eq!(braille_sparkline(&q, false), "⠁⠏⣿");
        assert_eq!(braille_sparkline(&q, true), "_:#");

        assert_eq!(SysmonSort::Rss.label(), "RSS");
        assert_eq!(SysmonSort::Rss.next().label(), "CPU");
        assert_eq!(SysmonSort::Cpu.next().label(), "STATUS");
        assert_eq!(SysmonSort::Status.next().label(), "RSS");
    }
}
