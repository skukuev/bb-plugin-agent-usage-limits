use crate::providers::PROVIDERS;
use crate::state_files::{read_json, write_json};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

static LOCALES: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../locales/registry.json"))
        .expect("valid dashboard locale registry")
});

pub fn supported_dashboard_language(language: &str) -> Option<&'static str> {
    LOCALES["languages"]
        .as_object()
        .expect("dashboard languages")
        .get_key_value(language)
        .map(|(id, _)| id.as_str())
}

#[derive(Clone, Copy)]
pub struct RefreshPolicy {
    pub freshness_seconds: u32,
    pub retry_seconds: u32,
}

impl RefreshPolicy {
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

const DEFAULT_REFRESH_POLICY: RefreshPolicy = RefreshPolicy {
    freshness_seconds: 120,
    retry_seconds: 0,
};

const REFRESH_FIELDS: [&str; 2] = ["freshnessSeconds", "retrySeconds"];

pub struct RefreshSettings {
    overrides: Value,
}

impl RefreshSettings {
    pub fn policy(&self) -> RefreshPolicy {
        RefreshPolicy {
            freshness_seconds: seconds(&self.overrides["freshnessSeconds"])
                .unwrap_or(DEFAULT_REFRESH_POLICY.freshness_seconds),
            retry_seconds: seconds(&self.overrides["retrySeconds"])
                .unwrap_or(DEFAULT_REFRESH_POLICY.retry_seconds),
        }
    }

    pub fn json(&self) -> Value {
        json!({
            "refreshPolicy": self.policy().json(),
            "refreshOverrides": self.overrides,
            "refreshDefaults": DEFAULT_REFRESH_POLICY.json(),
        })
    }

    pub fn updates(value: &Value) -> Option<&serde_json::Map<String, Value>> {
        let changes = value.as_object()?;
        (!changes.is_empty()
            && changes.iter().all(|(field, value)| {
                REFRESH_FIELDS.contains(&field.as_str())
                    && (value.is_null() || seconds(value).is_some())
            }))
        .then_some(changes)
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
        self.refresh().policy()
    }

    pub fn refresh(&self) -> RefreshSettings {
        let saved = read_json(&self.0);
        let value = &saved["refreshPolicy"];
        RefreshSettings {
            overrides: json!({
                "freshnessSeconds": seconds(&value["freshnessSeconds"]),
                "retrySeconds": seconds(&value["retrySeconds"]),
            }),
        }
    }

    pub fn update_refresh(
        &self,
        changes: &serde_json::Map<String, Value>,
    ) -> std::io::Result<RefreshSettings> {
        let mut settings = self.refresh();
        for (field, value) in changes {
            settings.overrides[field] = value.clone();
        }
        self.set("refreshPolicy", settings.overrides.clone())?;
        Ok(settings)
    }

    pub fn dashboard_language(&self) -> &'static str {
        read_json(&self.0)["dashboardLanguage"]
            .as_str()
            .and_then(supported_dashboard_language)
            .unwrap_or_else(|| LOCALES["default"].as_str().expect("default dashboard language"))
    }

    pub fn provider_order(&self) -> Value {
        let saved = read_json(&self.0);
        let order = &saved["providerOrder"];
        json!({
            "sync": order["sync"].as_bool().unwrap_or(true),
            "ids": order["ids"].as_array().cloned().unwrap_or_default(),
        })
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
