use crate::process::{self, ManagedChild, Result};
use serde_json::{json, Value};
use std::ffi::OsString;
use std::io::Write;
use std::process::{ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant};

pub fn read_snapshot(cli: &OsString, args: &[OsString]) -> Result<Value> {
    let mut session = Session::start(cli, args)?;
    let profile = session.call(1, "account/read", json!({"refreshToken": false}))?;
    let account = &profile["account"];
    if account["type"] != "chatgpt" {
        return Err("Вход в ChatGPT недоступен для Codex на этом хосте.".into());
    }
    let email = account["email"].as_str().ok_or("Codex не передал почту.")?;
    let plan = account["planType"]
        .as_str()
        .ok_or("Codex не передал тариф.")?;
    let quotas = session.call(2, "account/rateLimits/read", Value::Null)?;
    let mut groups = Vec::new();
    if let Some(buckets) = quotas["rateLimitsByLimitId"]
        .as_object()
        .filter(|buckets| !buckets.is_empty())
    {
        for (id, bucket) in buckets {
            groups.extend(group(id, bucket));
        }
    } else {
        groups.extend(group("codex", &quotas["rateLimits"]));
    }
    groups.sort_by_key(|group| group["id"] != "codex");

    let credits = &quotas["rateLimitResetCredits"];
    let resets = credits.as_object().map(|_| {
        let available: Vec<_> = credits["credits"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|credit| credit["status"] == "available")
            .map(|credit| json!({"expiresAt": credit["expiresAt"]}))
            .collect();
        json!({"availableCount": credits["availableCount"], "credits": available})
    });
    Ok(json!({
        "account": {"email": email, "plan": plan},
        "limits": groups,
        "resets": resets,
    }))
}

fn group(id: &str, bucket: &Value) -> Option<Value> {
    let windows: Vec<_> = ["primary", "secondary"]
        .iter()
        .filter_map(|name| {
            let window = &bucket[*name];
            let used = window["usedPercent"].as_f64()?;
            Some(json!({
                "durationMins": window["windowDurationMins"],
                "remainingPercent": (100.0 - used).clamp(0.0, 100.0),
                "resetsAt": window["resetsAt"],
            }))
        })
        .collect();
    if windows.is_empty() {
        return None;
    }
    Some(json!({
        "id": id,
        "name": bucket["limitName"].as_str().unwrap_or(if id == "codex" { "Codex" } else { id }),
        "windows": windows,
    }))
}

pub fn reset(cli: &OsString, key: &str) -> Result<Value> {
    let mut session = Session::start(cli, &[])?;
    let result = session.call(
        1,
        "account/rateLimitResetCredit/consume",
        json!({"idempotencyKey": key}),
    )?;
    match result["outcome"].as_str() {
        Some("reset" | "alreadyRedeemed" | "nothingToReset" | "noCredit") => Ok(result),
        _ => Err("Codex не подтвердил результат сброса.".into()),
    }
}

struct Session {
    _child: ManagedChild,
    input: ChildStdin,
    output: Receiver<std::io::Result<String>>,
    deadline: Instant,
}

impl Session {
    fn start(cli: &OsString, args: &[OsString]) -> Result<Self> {
        let mut command = Command::new(cli);
        command
            .args(args)
            .args(["app-server", "--listen", "stdio://"])
            .env("PATH", process::path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        for (key, _) in std::env::vars_os() {
            if matches!(
                key.to_string_lossy().to_ascii_lowercase().as_str(),
                "http_proxy" | "https_proxy" | "all_proxy" | "no_proxy"
            ) {
                command.env_remove(key);
            }
        }
        let mut child = ManagedChild(command.spawn()?);
        let input = child.0.stdin.take().expect("piped stdin");
        let output = process::lines(child.0.stdout.take().expect("piped stdout"));
        let mut session = Self {
            _child: child,
            input,
            output,
            deadline: Instant::now() + Duration::from_secs(15),
        };
        session.call(
            0,
            "initialize",
            json!({
                "clientInfo": {"name": "bb_provider_limits", "version": "1.0"},
                "capabilities": {"experimentalApi": true}
            }),
        )?;
        session.send(json!({"method": "initialized"}))?;
        Ok(session)
    }

    fn send(&mut self, message: Value) -> Result<()> {
        serde_json::to_writer(&mut self.input, &message)?;
        self.input.write_all(b"\n")?;
        self.input.flush()?;
        Ok(())
    }

    fn call(&mut self, id: u64, method: &str, params: Value) -> Result<Value> {
        let mut request = json!({"id": id, "method": method});
        if !params.is_null() {
            request["params"] = params;
        }
        self.send(request)?;
        loop {
            let time_left = self.deadline.saturating_duration_since(Instant::now());
            if time_left.is_zero() {
                return Err("Codex не ответил за 15 секунд.".into());
            }
            let line = self
                .output
                .recv_timeout(time_left)
                .map_err(|error| match error {
                    mpsc::RecvTimeoutError::Timeout => "Codex не ответил за 15 секунд.",
                    mpsc::RecvTimeoutError::Disconnected => {
                        "Codex App Server завершился до ответа."
                    }
                })??;
            let response: Value = serde_json::from_str(&line)?;
            if response["id"].as_u64() != Some(id) || response.get("method").is_some() {
                continue;
            }
            if response.get("error").is_some() {
                return Err(format!("Codex вернул ошибку при вызове {method}.").into());
            }
            return response
                .get("result")
                .cloned()
                .ok_or_else(|| "Codex не вернул результат.".into());
        }
    }
}
