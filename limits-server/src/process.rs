use std::cell::RefCell;
use std::ffi::OsString;
use std::io::{BufRead, BufReader};
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

pub fn cli(provider: &str) -> OsString {
    std::env::var_os(format!(
        "PROVIDER_LIMITS_{}_CLI",
        provider.to_ascii_uppercase()
    ))
    .unwrap_or_else(|| provider.into())
}

pub fn path() -> OsString {
    let mut paths = Vec::new();
    if let Some(home) = std::env::var_os("HOME").map(std::path::PathBuf::from) {
        paths.extend([home.join(".npm-global/bin"), home.join(".local/bin")]);
    }
    let installed = std::env::var_os("PATH").unwrap_or_default();
    paths.extend(std::env::split_paths(&installed));
    std::env::join_paths(paths).unwrap_or(installed)
}

pub struct ManagedChild(pub Child);

impl Drop for ManagedChild {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

pub fn lines(reader: impl std::io::Read + Send + 'static) -> Receiver<std::io::Result<String>> {
    let (sender, receiver) = mpsc::sync_channel(16);
    std::thread::spawn(move || {
        for line in BufReader::new(reader).lines() {
            let failed = line.is_err();
            if sender.send(line).is_err() || failed {
                break;
            }
        }
    });
    receiver
}

pub fn capture(command: &mut Command, timeout: Duration) -> Result<(bool, Vec<u8>)> {
    use std::io::Read;
    use std::process::Stdio;
    let mut child = ManagedChild(
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?,
    );
    let mut stdout = child.0.stdout.take().expect("piped stdout");
    let (sender, receiver) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = stdout
            .by_ref()
            .take(4 * 1024 * 1024)
            .read_to_end(&mut bytes);
        let _ = sender.send(result.map(|_| bytes));
    });
    let deadline = Instant::now() + timeout;
    let bytes = receive(&receiver, timeout, "Истекло время ожидания CLI.")??;
    loop {
        check_cancelled()?;
        if let Some(status) = child.0.try_wait()? {
            return Ok((status.success(), bytes));
        }
        if Instant::now() >= deadline {
            return Err("Истекло время ожидания CLI.".into());
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[derive(Default)]
pub struct Cancellation(AtomicBool);

impl Cancellation {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Release);
    }
}

thread_local! {
    static CANCELLATION: RefCell<Option<Arc<Cancellation>>> = const { RefCell::new(None) };
}

pub fn with_cancellation<T>(cancel: Arc<Cancellation>, operation: impl FnOnce() -> T) -> T {
    CANCELLATION.with(|current| {
        let previous = current.replace(Some(cancel));
        let result = operation();
        current.replace(previous);
        result
    })
}

pub fn check_cancelled() -> Result<()> {
    if CANCELLATION.with(|current| {
        current
            .borrow()
            .as_ref()
            .is_some_and(|cancel| cancel.0.load(Ordering::Acquire))
    }) {
        return Err("Обновление отменено.".into());
    }
    Ok(())
}

pub fn receive<T>(receiver: &Receiver<T>, timeout: Duration, timeout_message: &str) -> Result<T> {
    let deadline = Instant::now() + timeout;
    loop {
        check_cancelled()?;
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(timeout_message.into());
        }
        match receiver.recv_timeout(left.min(Duration::from_millis(100))) {
            Ok(value) => return Ok(value),
            Err(RecvTimeoutError::Disconnected) => return Err("CLI завершился до ответа.".into()),
            Err(RecvTimeoutError::Timeout) => continue,
        }
    }
}
