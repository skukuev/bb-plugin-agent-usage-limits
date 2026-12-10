"""Read quota and account metadata through the official Antigravity CLI."""

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import selectors
import shlex
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import monotonic


def read_usage(env):
    try:
        result = subprocess.run(
            ["agy", "usage", "--json"], env=env, stdin=subprocess.DEVNULL,
            capture_output=True, encoding="utf-8", errors="replace", timeout=20,
        )
    except FileNotFoundError:
        raise RuntimeError("Установите Antigravity CLI (agy) версии 1.5.22 или новее.") from None
    except subprocess.TimeoutExpired:
        raise RuntimeError("Antigravity CLI не вернул лимиты за 20 секунд.") from None

    try:
        payload = json.loads(result.stdout)
    except ValueError:
        payload = {}
    if not isinstance(payload, dict):
        payload = {}
    command = payload.get("command")
    if (result.returncode == 0 and payload.get("status") == "SUCCESS"
            and isinstance(command, dict) and command.get("name") == "usage"):
        data = command.get("data")
        if isinstance(data, dict) and isinstance(data.get("groups"), list):
            return data["groups"]

    diagnostic = f"{result.stderr} {result.stdout}".lower()
    if "api key" in diagnostic or "api-key" in diagnostic:
        raise RuntimeError("Квоты Antigravity доступны при входе через Google Account (agy login).")
    if any(hint in diagnostic for hint in ("authentication required", "sign in", "not logged in", "not signed in")):
        raise RuntimeError("Выполните вход в Antigravity командой agy login.")
    if "unknown command" in diagnostic or "usage of agy:" in diagnostic:
        raise RuntimeError("Обновите Antigravity CLI (agy) до версии 1.5.22 или новее.")
    raise RuntimeError("Antigravity CLI не вернул данные о лимитах. Проверьте agy usage --json.")


def quota_windows(groups):
    limits = []
    for group in groups:
        if not isinstance(group, dict) or not isinstance(group.get("buckets"), list):
            continue
        windows = []
        for bucket in group["buckets"]:
            if not isinstance(bucket, dict):
                continue
            fraction = bucket.get("remaining_fraction")
            count = bucket.get("remaining_count")
            window = {
                "label": {
                    "weekly": "Недельный лимит",
                    "five_hour": "Окно · 5 ч",
                }.get(str(bucket.get("window"))) or bucket.get("name") or "Лимит",
                "resetsAt": bucket.get("reset_time") if isinstance(bucket.get("reset_time"), str) else None,
            }
            if isinstance(fraction, (int, float)) and not isinstance(fraction, bool) and 0 <= fraction <= 1:
                window["usedPercent"] = (1 - fraction) * 100
            elif type(count) is int and count >= 0:
                window["remainingCount"] = count
            else:
                continue
            windows.append(window)
        if windows:
            limits.append({
                "name": group.get("name") or "Antigravity",
                "windows": windows,
            })
    return limits


def save_statusline(destination):
    """Keep only account fields from the status line's stdin, which includes session metadata."""
    data = json.load(sys.stdin)
    profile = {}
    for key in ("email", "plan_tier"):
        value = data.get(key)
        if isinstance(value, str) and value.strip():
            profile[key] = value.strip()
    if not profile:
        return
    with TemporaryDirectory(dir=destination.parent) as directory:
        pending = Path(directory) / "account.json"
        pending.write_text(json.dumps(profile), encoding="utf-8")
        pending.replace(destination)


def read_statusline(env):
    import fcntl
    import pty
    import struct
    import termios

    with TemporaryDirectory(prefix="bb-agy-") as directory, selectors.DefaultSelector() as selector:
        profile_path = Path(directory) / "account.json"
        callback_args = [sys.executable, str(Path(__file__).resolve()), str(profile_path)]
        callback = " ".join(shlex.quote(arg) for arg in callback_args)
        settings = json.dumps({"statusLine": {"type": "command", "command": callback}})
        master, slave = pty.openpty()
        try:
            fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 100, 0, 0))
            process = subprocess.Popen(
                ["agy", "--settings", settings], env={**env, "TERM": "xterm-256color"},
                stdin=slave, stdout=slave, stderr=slave, start_new_session=True,
            )
        except BaseException:
            os.close(master)
            raise
        finally:
            os.close(slave)

        profile = {}
        try:
            selector.register(master, selectors.EVENT_READ)
            deadline = monotonic() + 8
            while process.poll() is None and monotonic() < deadline:
                if selector.select(0.1):
                    try:
                        if not os.read(master, 65536):
                            break
                    except OSError:
                        break
                if profile_path.exists():
                    profile = json.loads(profile_path.read_text(encoding="utf-8"))
                    if profile.get("plan_tier") and profile.get("email"):
                        break
            return {"email": profile.get("email"), "plan": profile.get("plan_tier")}
        finally:
            os.close(master)
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


def read_agy_limits(env):
    limits = quota_windows(read_usage(env))
    try:
        account = read_statusline(env)
    except (ImportError, OSError, ValueError, subprocess.SubprocessError):
        account = {}
    return {
        "updatedAt": datetime.now(timezone.utc).isoformat(),
        "limits": limits,
        "account": account,
        "accountError": None if account.get("plan") else "Antigravity CLI не сообщил тариф.",
    }


if __name__ == "__main__":
    save_statusline(Path(sys.argv[1]))
