use crate::{agy, codex, kimi, process};
use serde_json::{json, Value};

pub fn read(id: &str, name: &str, enabled: bool) -> Value {
    if !enabled {
        return json!({"id": id, "name": name, "enabled": false});
    }
    let result = match id {
        "codex" => codex::read_snapshot(&process::cli("codex"), &[]).map(|mut snapshot| {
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
        }),
        "kimi" => kimi::read(),
        "agy" => agy::read(),
        _ => unreachable!("registered provider"),
    };
    let mut response = match result {
        Ok(mut snapshot) => {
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
