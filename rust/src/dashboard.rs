use crate::process::Result;
use crate::{codex, process, providers};
use serde_json::{json, Value};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tiny_http::{Header, Method, Request, Response, Server};

const PROVIDERS: [(&str, &str); 3] = [
    ("codex", "Codex"),
    ("kimi", "Kimi Code"),
    ("agy", "Antigravity"),
];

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
        settings: state_dir.join("provider-settings.json"),
        lock: Mutex::new(()),
    };
    std::thread::scope(|scope| -> Result<()> {
        while !done.load(Ordering::Acquire) {
            if let Some(request) = server.recv_timeout(Duration::from_millis(100))? {
                scope.spawn(|| dashboard.respond(request));
            }
        }
        Ok(())
    })
}

struct Dashboard {
    settings: PathBuf,
    lock: Mutex<()>,
}

impl Dashboard {
    fn respond(&self, mut request: Request) {
        let path = request.url().split('?').next().unwrap_or("").to_owned();
        let method = request.method().clone();
        let (status, content_type, body) = match (&method, path.as_str()) {
            (Method::Get | Method::Head, "/") => (
                200,
                "text/html; charset=utf-8",
                include_bytes!("../../index.html").to_vec(),
            ),
            (Method::Get | Method::Head, "/app.js") => (
                200,
                "text/javascript; charset=utf-8",
                include_bytes!("../../app.js").to_vec(),
            ),
            (Method::Get | Method::Head, "/style.css") => (
                200,
                "text/css; charset=utf-8",
                include_bytes!("../../style.css").to_vec(),
            ),
            (Method::Get | Method::Head, "/api/health") => {
                json_response(200, json!({"status": "ok", "backend": "rust"}))
            }
            (Method::Get, "/api/limits") => json_response(200, self.limits()),
            (Method::Head, "/api/limits") => error(405, "Используйте GET."),
            (Method::Post, _) if !permits_post(&request) => {
                error(403, "Откройте дашборд для выполнения этого действия.")
            }
            (Method::Post, "/api/providers") => self.toggle(&mut request),
            (Method::Post, "/api/reset") if self.settings()["codex"] == false => {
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

    fn settings(&self) -> Value {
        let saved: Value = std::fs::read(&self.settings)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Value::Object(
            PROVIDERS
                .into_iter()
                .map(|(id, _)| (id.into(), json!(saved[id] != false)))
                .collect(),
        )
    }

    fn limits(&self) -> Value {
        let settings = self.settings();
        let providers = std::thread::scope(|scope| {
            let jobs: Vec<_> = PROVIDERS
                .into_iter()
                .map(|(id, name)| {
                    let enabled = settings[id] != false;
                    scope.spawn(move || providers::read(id, name, enabled))
                })
                .collect();
            jobs.into_iter()
                .map(|job| job.join().expect("provider thread"))
                .collect::<Vec<_>>()
        });
        json!({"updatedAt": timestamp(), "providers": providers})
    }

    fn toggle(&self, request: &mut Request) -> Reply {
        let mut body = Vec::new();
        let payload = request
            .as_reader()
            .take(4097)
            .read_to_end(&mut body)
            .ok()
            .filter(|size| *size <= 4096)
            .and_then(|_| serde_json::from_slice::<Value>(&body).ok());
        let Some((id, enabled)) = payload
            .as_ref()
            .and_then(|data| Some((data["id"].as_str()?, data["enabled"].as_bool()?)))
            .filter(|(id, _)| PROVIDERS.iter().any(|(known, _)| known == id))
        else {
            return error(400, "Некорректный запрос переключения адаптера.");
        };
        let _guard = self.lock.lock().expect("settings lock");
        let mut settings = self.settings();
        settings[id] = json!(enabled);
        let write = || -> Result<()> {
            let dir = self.settings.parent().expect("settings directory");
            let mut pending = tempfile::NamedTempFile::new_in(dir)?;
            serde_json::to_writer(&mut pending, &settings)?;
            pending.persist(&self.settings)?;
            Ok(())
        };
        if write().is_err() {
            return error(500, "Не удалось сохранить настройки адаптеров.");
        }
        json_response(200, json!({"providers": settings}))
    }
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
