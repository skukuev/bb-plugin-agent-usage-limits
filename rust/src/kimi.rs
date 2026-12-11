use crate::process::{self, ManagedChild, Result};
use serde_json::{json, Map, Value};
use std::process::{Command, Stdio};
use std::time::Duration;

pub fn read(observed: &dyn Fn(&str)) -> Result<Value> {
    let mut child = ManagedChild(
        Command::new(process::cli("kimi"))
            .args(["web", "--port", "0", "--json"])
            .env("PATH", process::path())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?,
    );
    let output = process::lines(child.0.stdout.take().expect("piped stdout"));
    let ready: Value = serde_json::from_str(&process::receive(
        &output,
        Duration::from_secs(20),
        "Kimi Code не запустил локальный сервер.",
    )??)?;
    let origin = ready["origin"]
        .as_str()
        .ok_or("Kimi Code не передал адрес сервера.")?;
    let parsed = url::Url::parse(origin)?;
    if parsed.scheme() != "http"
        || !matches!(parsed.host_str(), Some("127.0.0.1" | "[::1]" | "::1"))
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.path() != "/"
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err("Kimi Code вернул некорректный адрес локального сервера.".into());
    }
    let token = ready["token"]
        .as_str()
        .filter(|value| !value.is_empty())
        .ok_or("Kimi Code не передал ключ локального сервера.")?;
    let agent = ureq::AgentBuilder::new()
        .try_proxy_from_env(false)
        .redirects(0)
        .timeout(Duration::from_secs(15))
        .build();
    let get = |path: &'static str| -> Result<Value> {
        let (sender, receiver) = std::sync::mpsc::sync_channel(1);
        let agent = agent.clone();
        let url = format!("{}{path}", origin.trim_end_matches('/'));
        let authorization = format!("Bearer {token}");
        std::thread::spawn(move || {
            let _ =
                sender.send(fetch(&agent, &url, &authorization).map_err(|error| error.to_string()));
        });
        Ok(process::receive(
            &receiver,
            Duration::from_secs(15),
            "Kimi Code не ответил за 15 секунд.",
        )??)
    };
    let account = account(&get("/api/v1/oauth/userinfo")?["userInfo"])?;
    if let Some(email) = account["email"].as_str() {
        observed(email);
    }
    if account["email"].is_null() || account["plan"].is_null() {
        return Err("Kimi Code не вернул почту или тариф.".into());
    }
    let usage = get("/api/v1/oauth/usage")?;
    let windows = windows(&usage["quota"]["usages"])?;
    let limits = if windows.is_empty() {
        vec![]
    } else {
        vec![json!({"id": "kimi", "name": "Kimi Code", "windows": windows})]
    };
    Ok(json!({"account": account, "limits": limits}))
}

fn fetch(agent: &ureq::Agent, url: &str, authorization: &str) -> Result<Value> {
    let response = agent.get(url).set("Authorization", authorization).call();
    let envelope: Value = match response {
        Ok(response) if response.status() == 200 => response.into_json()?,
        Err(ureq::Error::Status(401 | 403, _)) => {
            return Err("Выполните вход в Kimi Code командой kimi login.".into());
        }
        _ => return Err("Локальный сервер Kimi Code не подтвердил запрос.".into()),
    };
    let data = &envelope["data"];
    if envelope["code"] != 0 || data["kind"] != "ok" {
        return Err("Локальный сервер Kimi Code не вернул данные.".into());
    }
    Ok(data.clone())
}

fn windows(usages: &Value) -> Result<Vec<Value>> {
    let mut windows = Vec::new();
    for (key, label) in [
        ("limit5h", "5 ч"),
        ("limit7d", "1 нед"),
        ("monthTotal", "1 мес"),
    ] {
        let usage = &usages[key];
        let Some(percent) = percent(&usage["usedRatio"])? else {
            continue;
        };
        let mut window =
            json!({"label": label, "usedPercent": percent, "resetsAt": usage["resetAt"].as_str()});
        if key == "monthTotal" {
            if let Some(code_percent) = self::percent(&usages["monthCode"]["usedRatio"])? {
                window["codeUsedPercent"] = json!(code_percent);
            }
        }
        windows.push(window);
    }
    Ok(windows)
}

fn percent(value: &Value) -> Result<Option<f64>> {
    if value.is_null() {
        return Ok(None);
    }
    let ratio = value
        .as_f64()
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|ratio| ratio.is_finite())
        .ok_or("Некорректное значение квоты Kimi Code.")?;
    Ok(Some((ratio * 100.0).clamp(0.0, 100.0)))
}

fn account(profile: &Value) -> Result<Value> {
    if !profile.is_object() {
        return Err("Kimi Code не вернул учётную запись.".into());
    }
    let mut account = Map::new();
    for (target, source) in [
        ("name", "nickname"),
        ("login", "username"),
        ("email", "email"),
        ("plan", "userLevelName"),
        ("userId", "userId"),
        ("region", "region"),
        ("status", "status"),
        ("bio", "bio"),
        ("createdAt", "createdTime"),
        ("lastLoginAt", "lastLoginTime"),
    ] {
        if let Some(value) = profile[source].as_str().filter(|value| !value.is_empty()) {
            let value = match value {
                "REGION_OVERSEA" if target == "region" => "Международный",
                "USER_STATUS_NORMAL" if target == "status" => "Активна",
                other => other,
            };
            account.insert(target.into(), json!(value));
        }
    }
    let phone = &profile["phone"];
    let number = format!(
        "{}{}",
        phone["countryCode"].as_str().unwrap_or(""),
        phone["number"].as_str().unwrap_or("")
    );
    if !number.is_empty() {
        account.insert("phone".into(), json!(number));
    }
    Ok(Value::Object(account))
}
