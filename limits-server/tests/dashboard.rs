use serde_json::{json, Value};
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

struct Dashboard {
    child: Child,
    origin: String,
    agent: ureq::Agent,
    directory: std::sync::Arc<tempfile::TempDir>,
}

impl Dashboard {
    fn start(mode: &str) -> Self {
        Self::start_in(std::sync::Arc::new(tempfile::tempdir().unwrap()), mode)
    }

    fn start_in(directory: std::sync::Arc<tempfile::TempDir>, mode: &str) -> Self {
        let mode_file = directory.path().join("fixture-mode");
        std::fs::write(&mode_file, mode).unwrap();
        let fixture = |name| {
            format!(
                "{}/tests/fixtures/fake-{name}.cjs",
                env!("CARGO_MANIFEST_DIR")
            )
        };
        let mut child = Command::new(env!("CARGO_BIN_EXE_provider-limits-worker"))
            .args(["serve", "--port", "0", "--state-dir"])
            .arg(directory.path())
            .env("PROVIDER_LIMITS_CODEX_CLI", fixture("codex"))
            .env("PROVIDER_LIMITS_KIMI_CLI", fixture("kimi"))
            .env("PROVIDER_LIMITS_AGY_CLI", fixture("agy"))
            .env("PROVIDER_LIMITS_FIXTURE_MODE_FILE", mode_file)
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
            directory,
        };
        assert!(dashboard.origin.starts_with("http://127.0.0.1:"));
        dashboard
    }

    fn get(&self, path: &str) -> Value {
        self.agent
            .get(&format!("{}{path}", self.origin))
            .call()
            .unwrap()
            .into_json()
            .unwrap()
    }

    fn mode(&self, mode: &str) {
        std::fs::write(self.directory.path().join("fixture-mode"), mode).unwrap();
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
    let windows = providers[2]["limits"][0]["windows"].as_array().unwrap();
    assert_eq!(windows[0]["label"], "5 ч");
    assert_eq!(windows[0]["resetsAt"], "2026-12-13T16:00:00Z");
    assert_eq!(windows[1]["remainingCount"], 7);
    assert_eq!(windows[1]["resetsAt"], Value::Null);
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

#[test]
fn settings_and_saved_snapshots_are_available_without_refreshing() {
    let dashboard = Dashboard::start("");
    let get = |path| -> Value {
        dashboard
            .agent
            .get(&format!("{}{path}", dashboard.origin))
            .call()
            .unwrap()
            .into_json()
            .unwrap()
    };
    let before = get("/api/providers");
    assert_eq!(before["providers"][0]["enabled"], true);
    assert!(before["providers"][0]["updatedAt"].is_null());
    let updated = get("/api/limits/codex");
    assert_eq!(updated["account"]["plan"], "plus");
    assert!(updated["updatedAt"].is_string());
    let saved = get("/api/providers");
    assert_eq!(saved["providers"][0]["updatedAt"], updated["updatedAt"]);
    assert!(saved["providers"][1]["updatedAt"].is_null());
}

#[test]
fn keeps_the_successful_snapshot_and_its_timestamp_on_refresh_failure() {
    let dashboard = Dashboard::start("");
    let good = dashboard.get("/api/limits/codex");
    dashboard.mode("error");
    let failed = dashboard.get("/api/limits/codex");
    assert!(failed["error"].is_string());
    assert_eq!(failed["updatedAt"], good["updatedAt"]);
    assert_eq!(failed["limits"], good["limits"]);

    dashboard.mode("switched");
    let switched = dashboard.get("/api/limits/codex");
    assert!(switched["error"].is_string());
    assert!(switched["updatedAt"].is_null());
    assert!(switched["account"].is_null());
}

#[test]
fn restores_saved_snapshot_after_restart() {
    let directory = std::sync::Arc::new(tempfile::tempdir().unwrap());
    let dashboard = Dashboard::start_in(directory.clone(), "");
    let last = dashboard.get("/api/limits/codex");
    drop(dashboard);
    let dashboard = Dashboard::start_in(directory, "error");
    let restored = dashboard.get("/api/providers");
    assert_eq!(restored["providers"][0]["updatedAt"], last["updatedAt"]);
    assert_eq!(restored["providers"][0]["account"], last["account"]);
}

#[test]
fn disabling_cancels_the_in_flight_provider_and_discards_its_result() {
    let dashboard = Dashboard::start("timeout");
    let started = dashboard.directory.path().join("fixture-mode-started");
    std::thread::scope(|scope| {
        let request = scope.spawn(|| dashboard.get("/api/limits/codex"));
        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while !started.exists() {
            assert!(
                std::time::Instant::now() < deadline,
                "fake Codex did not start"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        dashboard
            .agent
            .post(&format!("{}/api/providers", dashboard.origin))
            .send_json(json!({"id": "codex", "enabled": false}))
            .unwrap();
        assert_eq!(request.join().unwrap()["enabled"], false);
        assert!(std::time::Instant::now() < deadline);
    });
}

#[test]
fn does_not_overwrite_a_known_tariff_when_antigravity_profile_is_incomplete() {
    let dashboard = Dashboard::start("");
    let good = dashboard.get("/api/limits/agy");
    assert_eq!(good["account"]["plan"], "Pro");
    dashboard.mode("agy-profile-error");
    let failed = dashboard.get("/api/limits/agy");
    assert!(failed["error"].is_string());
    assert_eq!(failed["account"]["plan"], "Pro");
    assert_eq!(failed["updatedAt"], good["updatedAt"]);
}

#[test]
fn waits_for_antigravity_tariff_after_the_initial_email() {
    let dashboard = Dashboard::start("agy-profile-staged");
    let provider = dashboard.get("/api/limits/agy");
    assert_eq!(provider["account"]["email"], "agy@example.test");
    assert_eq!(provider["account"]["plan"], "Pro");
    assert!(provider["accountError"].is_null());
}

#[test]
fn automatic_open_reuses_fresh_snapshots_and_manual_refresh_bypasses_the_policy() {
    let dashboard = Dashboard::start("");
    assert_eq!(
        dashboard.get("/api/providers")["refreshPolicy"],
        json!({
            "freshnessSeconds": 120, "retrySeconds": 0
        })
    );
    let fresh = dashboard.get("/api/limits/codex?mode=automatic");
    assert!(fresh["updatedAt"].is_string());

    dashboard.mode("error");
    let reopened = dashboard.get("/api/limits/codex?mode=automatic");
    assert_eq!(reopened["updatedAt"], fresh["updatedAt"]);
    assert!(reopened["error"].is_null());

    let manual = dashboard.get("/api/limits/codex");
    assert!(manual["error"].is_string());
    assert_eq!(manual["updatedAt"], fresh["updatedAt"]);
}

#[test]
fn retry_is_disabled_by_default_and_respects_the_configured_delay() {
    let dashboard = Dashboard::start("error");
    let failed = dashboard.get("/api/limits/codex?mode=automatic");
    assert!(failed["error"].is_string());
    assert!(failed["retryInMs"].is_null());

    dashboard.mode("");
    assert!(dashboard.get("/api/limits/codex?mode=automatic")["error"].is_string());
    assert!(dashboard.get("/api/limits/codex?mode=retry")["error"].is_string());

    dashboard
        .agent
        .post(&format!("{}/api/refresh-policy", dashboard.origin))
        .send_json(json!({"freshnessSeconds": 120, "retrySeconds": 2}))
        .unwrap();
    let early = dashboard.get("/api/limits/codex?mode=retry");
    assert!(early["error"].is_string());
    let remaining = early["retryInMs"].as_u64().unwrap();
    assert!(remaining > 0 && remaining <= 2_000);
    std::thread::sleep(Duration::from_millis(remaining + 25));
    let retried = dashboard.get("/api/limits/codex?mode=retry");
    assert!(retried["error"].is_null());
    assert_eq!(retried["account"]["plan"], "plus");
    assert!(retried["retryInMs"].is_null());
    assert_eq!(
        dashboard.get("/api/limits/codex?mode=retry")["updatedAt"],
        retried["updatedAt"]
    );
}

#[test]
fn refresh_intervals_persist_alongside_provider_switches() {
    let directory = std::sync::Arc::new(tempfile::tempdir().unwrap());
    let dashboard = Dashboard::start_in(directory.clone(), "");
    dashboard.get("/api/limits/codex?mode=automatic");
    let policy = json!({"freshnessSeconds": 0, "retrySeconds": 7});
    let settings = format!("{}/api/refresh-policy", dashboard.origin);
    assert!(matches!(
        dashboard
            .agent
            .post(&settings)
            .send_json(json!({"freshnessSeconds": 120, "retrySeconds": -1})),
        Err(ureq::Error::Status(400, _))
    ));
    dashboard
        .agent
        .post(&settings)
        .send_json(policy.clone())
        .unwrap();
    dashboard.mode("error");
    assert!(dashboard.get("/api/limits/codex?mode=automatic")["error"].is_string());
    dashboard
        .agent
        .post(&format!("{}/api/providers", dashboard.origin))
        .send_json(json!({"id": "agy", "enabled": false}))
        .unwrap();
    drop(dashboard);

    let dashboard = Dashboard::start_in(directory, "");
    let restored = dashboard.get("/api/providers");
    assert_eq!(restored["refreshPolicy"], policy);
    assert_eq!(restored["providers"][2]["enabled"], false);
}

#[test]
fn empty_refresh_fields_restore_defaults_without_changing_other_fields() {
    let directory = std::sync::Arc::new(tempfile::tempdir().unwrap());
    let dashboard = Dashboard::start_in(directory.clone(), "");
    let url = format!("{}/api/refresh-policy", dashboard.origin);
    let set = |changes| -> Value {
        dashboard
            .agent
            .post(&url)
            .send_json(changes)
            .unwrap()
            .into_json()
            .unwrap()
    };
    let initial = dashboard.get("/api/providers");
    assert_eq!(
        initial["refreshDefaults"],
        json!({"freshnessSeconds": 120, "retrySeconds": 0})
    );
    assert_eq!(
        initial["refreshOverrides"],
        json!({"freshnessSeconds": null, "retrySeconds": null})
    );
    set(json!({"freshnessSeconds": 30}));
    set(json!({"retrySeconds": 8}));
    let cleared = set(json!({"freshnessSeconds": null}));
    assert_eq!(
        cleared["refreshPolicy"],
        json!({"freshnessSeconds": 120, "retrySeconds": 8})
    );
    assert_eq!(
        cleared["refreshOverrides"],
        json!({"freshnessSeconds": null, "retrySeconds": 8})
    );
    let cleared = set(json!({"retrySeconds": null}));
    assert_eq!(cleared["refreshPolicy"], initial["refreshDefaults"]);
    let explicit = set(json!({"freshnessSeconds": 0}));
    assert_eq!(explicit["refreshPolicy"]["freshnessSeconds"], 0);
    drop(dashboard);

    let dashboard = Dashboard::start_in(directory, "");
    assert_eq!(
        dashboard.get("/api/providers")["refreshOverrides"],
        json!({"freshnessSeconds": 0, "retrySeconds": null})
    );
}

#[test]
fn persists_dashboard_language_without_overwriting_other_settings() {
    let dashboard = Dashboard::start("");
    assert_eq!(dashboard.get("/api/providers")["dashboardLanguage"], "en");
    dashboard
        .agent
        .post(&format!("{}/api/refresh-policy", dashboard.origin))
        .send_json(json!({"freshnessSeconds": 60}))
        .unwrap();
    let url = format!("{}/api/dashboard-language", dashboard.origin);
    for language in ["zh-Hans", "ja", "es", "fr", "de", "ru"] {
        dashboard
            .agent
            .post(&url)
            .send_json(json!({"dashboardLanguage": language}))
            .unwrap();
        assert_eq!(dashboard.get("/api/providers")["dashboardLanguage"], language);
    }
    assert!(matches!(
        dashboard.agent.post(&url).send_json(json!({"dashboardLanguage": "zz"})),
        Err(ureq::Error::Status(400, _))
    ));
    let directory = dashboard.directory.clone();
    drop(dashboard);

    let dashboard = Dashboard::start_in(directory, "");
    let settings = dashboard.get("/api/providers");
    assert_eq!(settings["dashboardLanguage"], "ru");
    assert_eq!(settings["refreshOverrides"]["freshnessSeconds"], 60);
}

#[test]
fn persists_manual_provider_order_with_sync_enabled_or_disabled() {
    let dashboard = Dashboard::start("");
    assert_eq!(
        dashboard.get("/api/providers")["providerOrder"],
        json!({"sync": true, "ids": []})
    );
    let url = format!("{}/api/provider-order", dashboard.origin);
    for sync in [false, true] {
        let order = json!({"sync": sync, "ids": ["agy", "codex", "kimi"]});
        let saved: Value = dashboard.agent.post(&url).send_json(order.clone())
            .unwrap().into_json().unwrap();
        assert_eq!(saved, order);
    }
    for ids in [json!(["agy", "agy"]), json!(["unknown"])] {
        assert!(matches!(
            dashboard.agent.post(&url).send_json(json!({"sync": false, "ids": ids})),
            Err(ureq::Error::Status(400, _))
        ));
    }
    let directory = dashboard.directory.clone();
    drop(dashboard);

    let dashboard = Dashboard::start_in(directory, "");
    assert_eq!(
        dashboard.get("/api/providers")["providerOrder"],
        json!({"sync": true, "ids": ["agy", "codex", "kimi"]})
    );
}
