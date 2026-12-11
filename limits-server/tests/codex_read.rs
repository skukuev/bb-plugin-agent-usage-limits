use serde_json::{json, Value};
use std::process::{Command, Output, Stdio};

fn read(mode: &str) -> Output {
    Command::new(env!("CARGO_BIN_EXE_provider-limits-worker"))
        .args([
            "codex-read",
            "--cli",
            "node",
            concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/fake-codex.cjs"),
        ])
        .env("PROVIDER_LIMITS_FIXTURE_MODE", mode)
        .stdin(Stdio::null())
        .output()
        .unwrap()
}

fn successful(mode: &str) -> Value {
    let output = read(mode);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

#[test]
fn normalizes_chatgpt_quota() {
    let snapshot = successful("");
    assert_eq!(
        snapshot["account"],
        json!({"email":"agent@example.test","plan":"plus"})
    );
    assert_eq!(
        snapshot["limits"][0]["windows"][0],
        json!({
            "durationMins": 300, "remainingPercent": 63.0, "resetsAt": 1_800_000_000
        })
    );
}

#[test]
fn accepts_legacy_single_bucket() {
    assert_eq!(successful("legacy")["limits"][0]["id"], "codex");
}

#[test]
fn keeps_quota_groups_unknown_window_fields_and_available_credits() {
    let snapshot = successful("groups");
    assert_eq!(snapshot["limits"][1]["name"], "Other");
    assert_eq!(
        snapshot["limits"][1]["windows"][0],
        json!({
            "durationMins": null, "remainingPercent": 0.0, "resetsAt": null
        })
    );
    assert_eq!(
        snapshot["resets"],
        json!({
            "availableCount": 1, "credits": [{"expiresAt": 1_800_001_000}]
        })
    );
}

#[test]
fn returns_an_error_without_a_snapshot_for_invalid_or_failed_responses() {
    for mode in ["logout", "error", "exit", "invalid"] {
        let output = read(mode);
        assert!(!output.status.success(), "{mode}");
        assert!(output.stdout.is_empty(), "{mode}");
        assert!(!output.stderr.is_empty(), "{mode}");
    }
}

#[test]
fn stops_waiting_when_codex_does_not_answer() {
    let output = read("timeout");
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert!(String::from_utf8_lossy(&output.stderr).contains("15 секунд"));
}
