use crate::providers::PROVIDERS;
use crate::state_files::{read_json, write_json};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

#[derive(Clone, Copy)]
pub struct RefreshPolicy {
    pub freshness_seconds: u32,
    pub retry_seconds: u32,
}

impl RefreshPolicy {
    pub fn parse(value: &Value) -> Option<Self> {
        Some(Self {
            freshness_seconds: seconds(&value["freshnessSeconds"])?,
            retry_seconds: seconds(&value["retrySeconds"])?,
        })
    }

    pub fn retry_delay(self, failed_at: Option<Instant>) -> Option<Duration> {
        let failed_at = failed_at?;
        (self.retry_seconds != 0).then(|| {
            Duration::from_secs(self.retry_seconds.into()).saturating_sub(failed_at.elapsed())
        })
    }

    pub fn automatic_due(self, failed_at: Option<Instant>, updated_at: Option<&str>) -> bool {
        if failed_at.is_some() {
            return self
                .retry_delay(failed_at)
                .is_some_and(|delay| delay.is_zero());
        }
        self.freshness_seconds == 0
            || updated_at
                .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
                .is_none_or(|updated| {
                    chrono::Utc::now().signed_duration_since(updated)
                        >= chrono::Duration::seconds(self.freshness_seconds.into())
                })
    }

    pub fn json(self) -> Value {
        json!({"freshnessSeconds": self.freshness_seconds, "retrySeconds": self.retry_seconds})
    }
}

fn seconds(value: &Value) -> Option<u32> {
    value.as_u64()?.try_into().ok()
}

pub struct Settings(PathBuf);

impl Settings {
    pub fn new(dir: &Path) -> Self {
        Self(dir.join("provider-settings.json"))
    }

    pub fn policy(&self) -> RefreshPolicy {
        let saved = read_json(&self.0);
        let value = &saved["refreshPolicy"];
        RefreshPolicy {
            freshness_seconds: seconds(&value["freshnessSeconds"]).unwrap_or(120),
            retry_seconds: seconds(&value["retrySeconds"]).unwrap_or(0),
        }
    }

    pub fn providers(&self) -> Value {
        let saved = read_json(&self.0);
        Value::Object(
            PROVIDERS
                .into_iter()
                .map(|(id, _)| (id.into(), json!(saved[id] != false)))
                .collect(),
        )
    }

    pub fn set(&self, key: &str, value: Value) -> std::io::Result<()> {
        let mut saved = read_json(&self.0);
        saved[key] = value;
        write_json(&self.0, &saved)
    }
}
