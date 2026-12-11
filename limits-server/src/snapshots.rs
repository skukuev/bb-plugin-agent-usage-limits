use crate::providers::PROVIDERS;
use crate::state_files::{read_json, write_json};
use crate::{
    process, providers,
    settings::{RefreshPolicy, Settings},
};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Instant;

#[derive(Clone, Copy)]
pub enum RefreshMode {
    Manual,
    Automatic,
    Periodic,
    Retry,
}

pub struct Snapshots {
    slots: [Slot; PROVIDERS.len()],
}

struct Slot {
    file: PathBuf,
    state: Mutex<State>,
    complete: Condvar,
}

struct State {
    enabled: bool,
    generation: u64,
    running: Option<Arc<process::Cancellation>>,
    saved: Value,
    current: Value,
    failed_at: Option<Instant>,
}

impl Snapshots {
    pub fn new(dir: &Path) -> Self {
        let settings = Settings::new(dir).providers();
        Self {
            slots: PROVIDERS.map(|(id, _)| {
                let file = dir.join(format!("snapshot-{id}.json"));
                let saved = read_json(&file);
                Slot {
                    file,
                    state: Mutex::new(State {
                        enabled: settings[id] != false,
                        generation: 0,
                        running: None,
                        current: saved.clone(),
                        failed_at: None,
                        saved,
                    }),
                    complete: Condvar::new(),
                }
            }),
        }
    }

    pub fn current(&self, index: usize, policy: RefreshPolicy) -> Value {
        let state = self.slots[index].state.lock().unwrap();
        status(index, &state, policy)
    }

    pub fn set_enabled(&self, index: usize, enabled: bool) {
        let slot = &self.slots[index];
        let mut state = slot.state.lock().unwrap();
        if state.enabled != enabled {
            state.enabled = enabled;
            state.generation += 1;
            if let Some(active) = state.running.take() {
                active.cancel();
            }
            state.current = state.saved.clone();
            state.failed_at = None;
            slot.complete.notify_all();
        }
    }

    pub fn stop(&self) {
        for index in 0..PROVIDERS.len() {
            self.set_enabled(index, false);
        }
    }

    pub fn refresh(&self, index: usize, mode: RefreshMode, policy: RefreshPolicy) -> Value {
        let slot = &self.slots[index];
        let (id, name) = PROVIDERS[index];
        let mut state = slot.state.lock().unwrap();
        let allowed = match mode {
            RefreshMode::Periodic => policy.freshness_seconds > 0 && state.failed_at.is_none(),
            RefreshMode::Retry => state.failed_at.is_some(),
            _ => true,
        };
        if !state.enabled || !allowed {
            return status(index, &state, policy);
        }
        let generation = state.generation;
        if state.running.is_some() {
            let state = slot
                .complete
                .wait_while(state, |state| {
                    state.running.is_some() && state.generation == generation
                })
                .unwrap();
            return status(index, &state, policy);
        }
        if !matches!(mode, RefreshMode::Manual)
            && !policy.automatic_due(state.failed_at, state.saved["updatedAt"].as_str())
        {
            return status(index, &state, policy);
        }
        let active = Arc::new(process::Cancellation::default());
        state.running = Some(active.clone());
        drop(state);

        let observed = |identity: &str| {
            let mut state = slot.state.lock().unwrap();
            if state.generation == generation
                && state.saved["account"]["email"]
                    .as_str()
                    .is_some_and(|email| email != identity)
            {
                let _ = write_json(&slot.file, &Value::Null);
                state.saved = Value::Null;
                state.current = Value::Null;
            }
        };
        let latest = process::with_cancellation(active, || providers::read(id, name, &observed));
        let mut state = slot.state.lock().unwrap();
        if state.generation != generation {
            return status(index, &state, policy);
        }
        state.running = None;
        let incomplete = ["email", "plan"].into_iter().any(|field| {
            state.saved["account"][field].is_string() && latest["account"][field].is_null()
        });
        let failure = if incomplete && latest["error"].is_null() {
            latest["accountError"].clone()
        } else {
            latest["error"].clone()
        };
        if failure.is_null() {
            if write_json(&slot.file, &latest).is_ok() {
                state.saved = latest;
            } else {
                state.current = error(state.saved.clone(), json!("Не удалось сохранить снимок."));
                state.failed_at = Some(Instant::now());
                slot.complete.notify_all();
                return status(index, &state, policy);
            }
            state.current = state.saved.clone();
            state.failed_at = None;
        } else {
            state.current = error(state.saved.clone(), failure);
            state.failed_at = Some(Instant::now());
        }
        slot.complete.notify_all();
        status(index, &state, policy)
    }
}

fn status(index: usize, state: &State, policy: RefreshPolicy) -> Value {
    let mut value = response(index, state);
    if state.enabled {
        value["automaticRefreshDue"] = json!(
            state.running.is_some()
                || policy.automatic_due(state.failed_at, state.saved["updatedAt"].as_str())
        );
        if state.running.is_none() {
            if let Some(delay) = policy.retry_delay(state.failed_at) {
                value["retryInMs"] = json!(delay.as_nanos().div_ceil(1_000_000) as u64);
            }
        }
    }
    value
}

fn response(index: usize, state: &State) -> Value {
    let (id, name) = PROVIDERS[index];
    let mut value = if state.enabled {
        state.current.clone()
    } else {
        Value::Null
    };
    value["id"] = json!(id);
    value["name"] = json!(name);
    value["enabled"] = json!(state.enabled);
    value
}

fn error(mut saved: Value, message: Value) -> Value {
    saved["error"] = message;
    saved
}
