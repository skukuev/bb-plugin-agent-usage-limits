use serde_json::{json, Value};
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

struct Dashboard {
    child: Child,
    origin: String,
    agent: ureq::Agent,
    _directory: tempfile::TempDir,
}

impl Dashboard {
    fn start(mode: &str) -> Self {
        let directory = tempfile::tempdir().unwrap();
        let fixture = |name| format!("{}/../tests/fake-{name}.cjs", env!("CARGO_MANIFEST_DIR"));
        let mut child = Command::new(env!("CARGO_BIN_EXE_provider-limits-worker"))
            .args(["serve", "--port", "0", "--state-dir"])
            .arg(directory.path())
            .env("PROVIDER_LIMITS_CODEX_CLI", fixture("codex"))
            .env("PROVIDER_LIMITS_KIMI_CLI", fixture("kimi"))
            .env("PROVIDER_LIMITS_AGY_CLI", fixture("agy"))
            .env("PROVIDER_LIMITS_FIXTURE_MODE", mode)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut origin = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut origin)
            .unwrap();
        let dashboard = Self {
            child,
            origin: origin.trim().into(),
            agent: ureq::AgentBuilder::new()
                .timeout(Duration::from_secs(8))
                .build(),
            _directory: directory,
        };
        assert!(dashboard.origin.starts_with("http://127.0.0.1:"));
        dashboard
    }

    fn limits(&self) -> Value {
        self.agent
            .get(&format!("{}/api/limits", self.origin))
            .call()
            .unwrap()
            .into_json()
            .unwrap()
    }
}

impl Drop for Dashboard {
    fn drop(&mut self) {
        drop(self.child.stdin.take());
        let _ = self.child.wait();
    }
}

#[test]
fn displays_independent_provider_snapshots_and_preserves_wire_format() {
    let dashboard = Dashboard::start("");
    let snapshot = dashboard.limits();
    let providers = snapshot["providers"].as_array().unwrap();
    assert_eq!(providers[0]["account"]["plan"], "plus");
    assert_eq!(providers[0]["limits"][0]["windows"][0]["usedPercent"], 37.0);
    assert_eq!(providers[1]["account"]["email"], "kimi@example.test");
    assert_eq!(
        providers[1]["limits"][0]["windows"][1]["codeUsedPercent"],
        50.0
    );
    assert_eq!(providers[2]["account"]["plan"], "Pro");
    assert_eq!(providers[2]["limits"][0]["windows"][1]["remainingCount"], 7);
}

#[test]
fn disables_a_provider_and_forwards_confirmed_reset_keys() {
    let dashboard = Dashboard::start("logout");
    let snapshot = dashboard.limits();
    assert!(snapshot["providers"][0]["error"].is_string());
    assert_eq!(snapshot["providers"][1]["error"], Value::Null);
    let response: Value = dashboard
        .agent
        .post(&format!("{}/api/reset", dashboard.origin))
        .set("X-Codex-Reset-Id", "d9428888-122b-4ae1-b85b-ff0a824110d2")
        .send_json(json!({}))
        .unwrap()
        .into_json()
        .unwrap();
    assert_eq!(response, json!({"outcome": "reset"}));
    dashboard
        .agent
        .post(&format!("{}/api/providers", dashboard.origin))
        .send_json(json!({"id": "codex", "enabled": false}))
        .unwrap();
    assert_eq!(
        dashboard.limits()["providers"][0],
        json!({
            "id": "codex", "name": "Codex", "enabled": false
        })
    );
}

#[test]
fn rejects_invalid_mutations_and_preserves_reset_retry_key() {
    let dashboard = Dashboard::start("reset-error");
    let reset = format!("{}/api/reset", dashboard.origin);
    let status = |result| match result {
        Err(ureq::Error::Status(code, _)) => code,
        other => panic!("Expected an HTTP error, got {other:?}"),
    };
    assert_eq!(
        status(dashboard.agent.post(&reset).send_json(json!({}))),
        403
    );
    assert_eq!(
        status(
            dashboard
                .agent
                .post(&reset)
                .set("X-Codex-Reset-Id", "bad")
                .send_json(json!({}))
        ),
        400
    );
    for _ in 0..2 {
        assert_eq!(
            status(
                dashboard
                    .agent
                    .post(&reset)
                    .set("X-Codex-Reset-Id", "d9428888-122b-4ae1-b85b-ff0a824110d2")
                    .send_json(json!({}))
            ),
            502
        );
    }
    assert_eq!(
        status(
            dashboard
                .agent
                .post(&format!("{}/api/providers", dashboard.origin))
                .set("Sec-Fetch-Site", "cross-site")
                .send_json(json!({"id": "codex", "enabled": false}))
        ),
        403
    );
}
