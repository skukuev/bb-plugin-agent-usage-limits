use crate::process::Result;
use crate::providers::{self, PROVIDERS};
use crate::{
    adapters::codex,
    process,
    settings::{supported_dashboard_language, RefreshSettings, Settings},
    snapshots,
};
use serde_json::{json, Value};
use snapshots::{RefreshMode, Snapshots};
use std::io::{self, Read};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tiny_http::{Header, Method, Request, Response, Server};

pub fn serve(port: u16, state_dir: &Path) -> Result<()> {
    let server = Server::http(("127.0.0.1", port)).map_err(|error| error.to_string())?;
    println!("http://{}", server.server_addr());
    let done = std::sync::Arc::new(AtomicBool::new(false));
    let stop = done.clone();
    std::thread::spawn(move || {
        let _ = io::copy(&mut io::stdin().lock(), &mut io::sink());
        stop.store(true, Ordering::Release);
    });
    let dashboard = Dashboard {
        settings: Settings::new(state_dir),
        lock: Mutex::new(()),
        snapshots: Snapshots::new(state_dir),
    };
    std::thread::scope(|scope| -> Result<()> {
        while !done.load(Ordering::Acquire) {
            if let Some(request) = server.recv_timeout(Duration::from_millis(100))? {
                scope.spawn(|| dashboard.respond(request));
            }
        }
        dashboard.snapshots.stop();
        Ok(())
    })
}

struct Dashboard {
    settings: Settings,
    lock: Mutex<()>,
    snapshots: Snapshots,
}

impl Dashboard {
    fn respond(&self, mut request: Request) {
        let (path, query) = request.url().split_once('?').unwrap_or((request.url(), ""));
        let mode = match query {
            "mode=automatic" => RefreshMode::Automatic,
            "mode=retry" => RefreshMode::Retry,
            _ => RefreshMode::Manual,
        };
        let path = path.to_owned();
        let method = request.method().clone();
        let (status, content_type, body) = match (&method, path.as_str()) {
            (Method::Get | Method::Head, "/api/health") => {
                json_response(200, json!({"status": "ok", "backend": "rust"}))
            }
            (Method::Get, "/api/limits") => json_response(200, self.limits()),
            (Method::Get, "/api/providers") => {
                let refresh = self.settings.refresh();
                let policy = refresh.policy();
                let mut response = refresh.json();
                response["dashboardLanguage"] = json!(self.settings.dashboard_language());
                response["providerOrder"] = self.settings.provider_order();
                response["providers"] = json!((0..PROVIDERS.len())
                    .map(|index| self.snapshots.current(index, policy))
                    .collect::<Vec<_>>());
                json_response(200, response)
            }
            (Method::Get, path) if path.starts_with("/api/limits/") => {
                match providers::index(path.trim_start_matches("/api/limits/")) {
                    Some(index) => json_response(
                        200,
                        self.snapshots.refresh(index, mode, self.settings.policy()),
                    ),
                    None => error(404, "Провайдер не найден."),
                }
            }
            (Method::Head, "/api/limits") => error(405, "Используйте GET."),
            (Method::Post, _) if !permits_post(&request) => {
                error(403, "Откройте дашборд для выполнения этого действия.")
            }
            (Method::Post, "/api/providers") => self.toggle(&mut request),
            (Method::Post, "/api/provider-order") => self.update_provider_order(&mut request),
            (Method::Post, "/api/refresh-policy") => self.update_policy(&mut request),
            (Method::Post, "/api/dashboard-language") => self.update_language(&mut request),
            (Method::Post, "/api/reset") if self.settings.providers()["codex"] == false => {
                error(409, "Адаптер Codex отключён.")
            }
            (Method::Post, "/api/reset") => reset(&request),
            _ => error(404, "Действие не найдено."),
        };
        let mut response = Response::from_data(body).with_status_code(status);
        for (name, value) in [
            ("Content-Type", content_type), ("Cache-Control", "no-store"),
            ("X-Content-Type-Options", "nosniff"), ("X-Frame-Options", "DENY"),
            ("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'"),
        ] {
            response.add_header(Header::from_bytes(name, value).expect("static HTTP header"));
        }
        let _ = request.respond(response);
    }

    fn limits(&self) -> Value {
        let policy = self.settings.policy();
        let providers = std::thread::scope(|scope| {
            let jobs: Vec<_> = PROVIDERS
                .iter()
                .enumerate()
                .map(|(index, _)| {
                    scope.spawn(move || self.snapshots.refresh(index, RefreshMode::Manual, policy))
                })
                .collect();
            jobs.into_iter()
                .map(|job| job.join().expect("provider thread"))
                .collect::<Vec<_>>()
        });
        json!({"updatedAt": timestamp(), "providers": providers})
    }

    fn toggle(&self, request: &mut Request) -> Reply {
        let payload = payload(request);
        let Some((id, enabled)) = payload
            .as_ref()
            .and_then(|data| Some((data["id"].as_str()?, data["enabled"].as_bool()?)))
            .filter(|(id, _)| PROVIDERS.iter().any(|(known, _)| known == id))
        else {
            return error(400, "Invalid provider toggle request.");
        };
        let _guard = self.lock.lock().expect("settings lock");
        if self.settings.set(id, json!(enabled)).is_err() {
            return error(500, "Could not save provider settings.");
        }
        self.snapshots
            .set_enabled(providers::index(id).expect("validated provider"), enabled);
        json_response(200, json!({"providers": self.settings.providers()}))
    }

    fn update_provider_order(&self, request: &mut Request) -> Reply {
        let data = payload(request);
        let Some((sync, ids)) = data
            .as_ref()
            .and_then(|order| Some((order["sync"].as_bool()?, order["ids"].as_array()?)))
            .filter(|(_, ids)| {
                let mut seen = std::collections::HashSet::new();
                ids.iter().all(|id| {
                    id.as_str()
                        .is_some_and(|id| providers::index(id).is_some() && seen.insert(id))
                })
            })
        else {
            return error(400, "Invalid provider order.");
        };
        let order = json!({"sync": sync, "ids": ids});
        let _guard = self.lock.lock().expect("settings lock");
        match self.settings.set("providerOrder", order.clone()) {
            Ok(()) => json_response(200, order),
            Err(_) => error(500, "Could not save the provider order."),
        }
    }

    fn update_language(&self, request: &mut Request) -> Reply {
        let data = payload(request);
        let Some(language) = data
            .as_ref()
            .and_then(|data| data["dashboardLanguage"].as_str())
            .and_then(supported_dashboard_language)
        else {
            return error(400, "Choose a supported dashboard language.");
        };
        let _guard = self.lock.lock().expect("settings lock");
        match self.settings.set("dashboardLanguage", json!(language)) {
            Ok(()) => json_response(200, json!({"dashboardLanguage": language})),
            Err(_) => error(500, "Could not save the dashboard language."),
        }
    }

    fn update_policy(&self, request: &mut Request) -> Reply {
        let changes = payload(request);
        let Some(changes) = changes.as_ref().and_then(RefreshSettings::updates) else {
            return error(
                400,
                "Enter a non-negative whole number of seconds or leave the field blank.",
            );
        };
        let _guard = self.lock.lock().expect("settings lock");
        match self.settings.update_refresh(changes) {
            Ok(settings) => json_response(200, settings.json()),
            Err(_) => error(500, "Could not save the refresh intervals."),
        }
    }
}

fn payload(request: &mut Request) -> Option<Value> {
    let mut body = Vec::new();
    request
        .as_reader()
        .take(4097)
        .read_to_end(&mut body)
        .ok()
        .filter(|size| *size <= 4096)?;
    serde_json::from_slice(&body).ok()
}

fn reset(request: &Request) -> Reply {
    let Some(key) = header(request, "X-Codex-Reset-Id") else {
        return error(403, "Откройте дашборд для сброса лимита.");
    };
    if !uuid::Uuid::parse_str(key)
        .is_ok_and(|value| value.get_version_num() == 4 && value.to_string() == key)
    {
        return error(400, "Некорректный идентификатор сброса.");
    }
    match codex::reset(&process::cli("codex"), key) {
        Ok(outcome) => json_response(200, outcome),
        Err(_) => error(
            502,
            "Codex не подтвердил результат. Повторите тот же запрос сброса.",
        ),
    }
}

fn header<'a>(request: &'a Request, name: &'static str) -> Option<&'a str> {
    request
        .headers()
        .iter()
        .find(|field| field.field.equiv(name))
        .map(|field| field.value.as_str())
}

fn permits_post(request: &Request) -> bool {
    header(request, "Sec-Fetch-Site").is_none_or(|value| value == "same-origin")
        && header(request, "Content-Type")
            .is_some_and(|value| value.split(';').next() == Some("application/json"))
}

type Reply = (u16, &'static str, Vec<u8>);

fn json_response(status: u16, body: Value) -> Reply {
    (
        status,
        "application/json; charset=utf-8",
        body.to_string().into_bytes(),
    )
}

fn error(status: u16, message: &str) -> Reply {
    json_response(status, json!({"error": message}))
}

fn timestamp() -> String {
    chrono::Utc::now().to_rfc3339()
}
