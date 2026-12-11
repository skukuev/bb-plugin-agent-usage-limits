use crate::{process, providers};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};

pub const PROVIDERS: [(&str, &str); 3] = [
    ("codex", "Codex"),
    ("kimi", "Kimi Code"),
    ("agy", "Antigravity"),
];

pub fn index(id: &str) -> Option<usize> {
    PROVIDERS.iter().position(|(known, _)| *known == id)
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
}

impl Snapshots {
    pub fn new(dir: &Path) -> Self {
        let settings = read_json(&dir.join("provider-settings.json"));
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
                        saved,
                    }),
                    complete: Condvar::new(),
                }
            }),
        }
    }

    pub fn current(&self, index: usize) -> Value {
        let state = self.slots[index].state.lock().unwrap();
        response(index, &state)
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
            slot.complete.notify_all();
        }
    }

    pub fn stop(&self) {
        for index in 0..PROVIDERS.len() {
            self.set_enabled(index, false);
        }
    }

    pub fn refresh(&self, index: usize) -> Value {
        let slot = &self.slots[index];
        let (id, name) = PROVIDERS[index];
        let mut state = slot.state.lock().unwrap();
        if !state.enabled {
            return response(index, &state);
        }
        let generation = state.generation;
        if state.running.is_some() {
            let state = slot
                .complete
                .wait_while(state, |state| {
                    state.running.is_some() && state.generation == generation
                })
                .unwrap();
            return response(index, &state);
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
            return response(index, &state);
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
                slot.complete.notify_all();
                return response(index, &state);
            }
            state.current = state.saved.clone();
        } else {
            state.current = error(state.saved.clone(), failure);
        }
        slot.complete.notify_all();
        response(index, &state)
    }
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

fn read_json(path: &Path) -> Value {
    std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .filter(Value::is_object)
        .unwrap_or_default()
}

pub fn write_json(path: &Path, value: &Value) -> std::io::Result<()> {
    let mut pending = tempfile::NamedTempFile::new_in(path.parent().expect("state directory"))?;
    serde_json::to_writer(&mut pending, value)?;
    pending.persist(path)?;
    Ok(())
}
