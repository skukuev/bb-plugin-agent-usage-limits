use crate::{
    adapters::{agy, codex, kimi},
    process,
};
use serde_json::{json, Value};

pub const PROVIDERS: [(&str, &str); 3] = [
    ("codex", "Codex"),
    ("kimi", "Kimi Code"),
    ("agy", "Antigravity"),
];

pub fn index(id: &str) -> Option<usize> {
    PROVIDERS.iter().position(|(known, _)| *known == id)
}

pub fn read(id: &str, name: &str, observed: &dyn Fn(&str)) -> Value {
    let result = match id {
        "codex" => {
            codex::read_with_identity(&process::cli("codex"), &[], observed).map(|mut snapshot| {
                snapshot["account"]["type"] = json!("chatgpt");
                if let Some(groups) = snapshot["limits"].as_array_mut() {
                    for group in groups {
                        if let Some(windows) = group["windows"].as_array_mut() {
                            for window in windows {
                                if let Some(remaining) = window["remainingPercent"].as_f64() {
                                    window["usedPercent"] = json!(100.0 - remaining);
                                }
                            }
                        }
                    }
                }
                snapshot
            })
        }
        "kimi" => kimi::read(observed),
        "agy" => agy::read(observed),
        _ => unreachable!("registered provider"),
    };
    let mut response = match result {
        Ok(mut snapshot) => {
            if let Some(email) = snapshot["account"]["email"].as_str() {
                observed(email);
            }
            snapshot["updatedAt"] = json!(chrono::Utc::now().to_rfc3339());
            snapshot["error"] = Value::Null;
            snapshot
        }
        Err(error) => json!({"error": error.to_string()}),
    };
    response["id"] = json!(id);
    response["name"] = json!(name);
    response["enabled"] = json!(true);
    response
}
