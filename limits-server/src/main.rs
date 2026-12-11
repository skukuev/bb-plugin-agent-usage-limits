mod adapters;
use adapters::{agy, codex};
mod dashboard;
mod process;
mod providers;
mod settings;
mod snapshots;
mod state_files;

use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let result = match args.as_slice() {
        [operation, port_flag, port, state_flag, state_dir]
            if operation == "serve" && port_flag == "--port" && state_flag == "--state-dir" =>
        {
            return finish(
                port.to_string_lossy()
                    .parse::<u16>()
                    .map_err(Into::into)
                    .and_then(|port| dashboard::serve(port, std::path::Path::new(state_dir))),
            );
        }
        [operation, destination] if operation == "agy-statusline" => {
            return finish(agy::save_statusline(std::path::Path::new(destination)));
        }
        [operation, flag, cli, extra @ ..] if operation == "codex-read" && flag == "--cli" => {
            codex::read_snapshot(cli, extra)
        }
        _ => Err("Usage: provider-limits-worker codex-read --cli EXECUTABLE [ARGS...]".into()),
    };
    match result {
        Ok(snapshot) => {
            println!("{snapshot}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}

fn finish(result: process::Result<()>) -> ExitCode {
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{error}");
            ExitCode::FAILURE
        }
    }
}
