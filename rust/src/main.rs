mod codex;

use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let result = match args.as_slice() {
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
