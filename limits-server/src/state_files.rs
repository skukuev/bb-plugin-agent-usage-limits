use serde_json::Value;
use std::path::Path;

pub fn read_json(path: &Path) -> Value {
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
