use crate::process::{self, Result};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde_json::{json, Map, Value};
use std::io::{self, Write};
use std::path::Path;
use std::process::Command;
use std::time::{Duration, Instant};

pub fn read(observed: &dyn Fn(&str)) -> Result<Value> {
    let account = read_profile().unwrap_or_else(|_| json!({}));
    process::check_cancelled()?;
    if let Some(email) = account["email"].as_str() {
        observed(email);
    }
    let (success, output) = process::capture(
        Command::new(process::cli("agy"))
            .args(["usage", "--json"])
            .env("PATH", process::path()),
        Duration::from_secs(20),
    )?;
    let payload: Value = serde_json::from_slice(&output).unwrap_or_default();
    if !success || payload["status"] != "SUCCESS" || payload["command"]["name"] != "usage" {
        return Err("Antigravity CLI не вернул квоты. Проверьте вход через Google Account и agy usage --json.".into());
    }
    let groups = payload["command"]["data"]["groups"]
        .as_array()
        .ok_or("Antigravity CLI не вернул группы лимитов.")?;
    let limits: Vec<_> = groups.iter().filter_map(quota_group).collect();
    let account_error = match (account["email"].is_string(), account["plan"].is_string()) {
        (true, true) => None,
        (true, false) => Some("Antigravity CLI не сообщил тариф."),
        (false, true) => Some("Antigravity CLI не сообщил почту."),
        (false, false) => Some("Antigravity CLI не сообщил почту и тариф."),
    };
    Ok(json!({"account": account, "accountError": account_error, "limits": limits}))
}

fn quota_group(group: &Value) -> Option<Value> {
    let windows: Vec<_> = group["buckets"]
        .as_array()?
        .iter()
        .filter_map(|bucket| {
            let label = match bucket["window"].as_str() {
                Some("weekly") => "1 нед",
                Some("5h" | "five_hour") => "5 ч",
                _ => "Неизвестно",
            };
            let mut window = json!({"label": label, "name": bucket["name"], "resetsAt": bucket["reset_time"].as_str()});
            if let Some(fraction) = bucket["remaining_fraction"]
                .as_f64()
                .filter(|v| (0.0..=1.0).contains(v))
            {
                window["usedPercent"] = json!((1.0 - fraction) * 100.0);
            } else {
                window["remainingCount"] = json!(bucket["remaining_count"].as_u64()?);
            }
            Some(window)
        })
        .collect();
    (!windows.is_empty()).then(|| {
        json!({
            "name": group["name"].as_str().unwrap_or("Antigravity"), "windows": windows
        })
    })
}

fn read_profile() -> Result<Value> {
    let directory = tempfile::tempdir()?;
    let profile = directory.path().join("account.json");
    let executable = std::env::current_exe()?;
    let callback = format!("{} agy-statusline {}", quote(&executable), quote(&profile));
    let settings = json!({"statusLine":{"type":"command","command":callback}}).to_string();
    let pty = native_pty_system().openpty(PtySize {
        rows: 24,
        cols: 100,
        pixel_width: 0,
        pixel_height: 0,
    })?;
    let mut command = CommandBuilder::new(process::cli("agy"));
    command.args(["--settings", &settings]);
    command.env("PATH", process::path());
    command.env("TERM", "xterm-256color");
    let mut reader = pty.master.try_clone_reader()?;
    let child = pty.slave.spawn_command(command)?;
    let mut child = PtyChild(child);
    drop(pty.slave);
    std::thread::spawn(move || {
        let _ = io::copy(&mut reader, &mut io::sink());
    });

    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        process::check_cancelled()?;
        let finished = child.0.try_wait()?.is_some() || Instant::now() >= deadline;
        if let Ok(data) = std::fs::read(&profile) {
            let account: Value = serde_json::from_slice(&data)?;
            if finished || (account["email"].is_string() && account["plan_tier"].is_string()) {
                return Ok(json!({"email": account["email"], "plan": account["plan_tier"]}));
            }
        }
        if finished {
            return Ok(json!({}));
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

struct PtyChild(Box<dyn portable_pty::Child + Send + Sync>);

impl Drop for PtyChild {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn quote(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', "'\\''"))
}

pub fn save_statusline(destination: &Path) -> Result<()> {
    let payload: Value = serde_json::from_reader(io::stdin().lock())?;
    let mut profile = Map::new();
    for field in ["email", "plan_tier"] {
        if let Some(value) = payload[field]
            .as_str()
            .map(str::trim)
            .filter(|v| !v.is_empty())
        {
            profile.insert(field.into(), json!(value));
        }
    }
    if !profile.is_empty() {
        let parent = destination
            .parent()
            .ok_or("Ожидался путь к профилю Antigravity.")?;
        let mut pending = tempfile::NamedTempFile::new_in(parent)?;
        serde_json::to_writer(&mut pending, &profile)?;
        pending.flush()?;
        pending.persist(destination)?;
    }
    Ok(())
}
