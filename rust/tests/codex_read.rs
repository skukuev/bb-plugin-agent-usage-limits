use serde_json::{json, Value};
use std::io::Write;
use std::process::{Command, Stdio};

#[test]
fn reads_a_chatgpt_snapshot_and_normalizes_the_remaining_quota() {
    let mut worker = Command::new(env!("CARGO_BIN_EXE_provider-limits-worker"))
        .args([
            "codex-read",
            "--cli",
            "/usr/bin/env",
            "python3",
            "-u",
            "-c",
            FAKE_CODEX,
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    // Closing stdin also verifies the operation requires no input from BB.
    worker.stdin.take().unwrap().flush().unwrap();
    let output = worker.wait_with_output().unwrap();
    assert!(output.status.success());
    let snapshot: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(
        snapshot["account"],
        json!({"email":"agent@example.test","plan":"plus"})
    );
    assert_eq!(
        snapshot["limits"][0]["windows"][0],
        json!({
            "durationMins": 300,
            "remainingPercent": 63.0,
            "resetsAt": 1_800_000_000
        })
    );
}

const FAKE_CODEX: &str = include_str!("../../tests/fake_codex.py");
