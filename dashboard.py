"""Serve signed-in provider quota windows on the local BB host."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import os
from pathlib import Path
import selectors
import subprocess
import threading
from time import monotonic
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen
from uuid import UUID

from agy_limits import read_agy_limits


def _augmented_env():
    """BB may spawn us with a sanitized PATH that misses user CLI install dirs."""
    env = dict(os.environ)
    extra = [str(Path.home() / ".npm-global" / "bin"), str(Path.home() / ".local" / "bin")]
    env["PATH"] = os.pathsep.join(extra + [env.get("PATH", "")])
    return env


def _child_env():
    """Child CLIs call external APIs; strip this host's proxy config, which blocks them."""
    env = _augmented_env()
    for key in list(env):
        if key.lower() in ("http_proxy", "https_proxy", "all_proxy", "no_proxy"):
            del env[key]
    return env


@contextmanager
def codex_session():
    command = ["codex", "app-server", "--listen", "stdio://"]
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, env=_child_env()) as process, selectors.DefaultSelector() as selector:
        selector.register(process.stdout, selectors.EVENT_READ)
        deadline = monotonic() + 15
        buffer = bytearray()

        def send(message):
            process.stdin.write(json.dumps(message).encode() + b"\n")
            process.stdin.flush()

        def receive(request_id):
            while monotonic() < deadline:
                if b"\n" in buffer:
                    line, _, rest = buffer.partition(b"\n")
                    buffer[:] = rest
                    reply = json.loads(line)
                    if reply.get("id") != request_id or "method" in reply:
                        continue
                    if "error" in reply:
                        message = reply["error"].get("message", "").lower()
                        if "auth" in message or "logged in" in message or "chatgpt" in message:
                            raise RuntimeError("Вход в ChatGPT недоступен для Codex на этом хосте.")
                        if "workspace routing" in message:
                            # codex_models_manager не смог открыть chatgpt.com (Cloudflare 403)
                            # и заблокировал учётные запросы.
                            raise RuntimeError("Сеть ChatGPT недоступна для Codex на этом хосте: "
                                               "chatgpt.com отвечает 403. Проверьте доступ к chatgpt.com "
                                               "или прокси-настройки.")
                        raise RuntimeError(f"Codex вернул ошибку: {reply['error'].get('message') or reply['error'].get('code')}")
                    return reply["result"]
                if not selector.select(max(0, deadline - monotonic())):
                    break
                chunk = os.read(process.stdout.fileno(), 65536)
                if not chunk:
                    raise RuntimeError("Codex App Server завершился до ответа.")
                buffer.extend(chunk)
            raise RuntimeError("Codex не ответил за 15 секунд.")

        request_id = 0

        def call(method, params=None):
            nonlocal request_id
            request_id += 1
            message = {"id": request_id, "method": method}
            if params is not None:
                message["params"] = params
            send(message)
            return receive(request_id)

        try:
            send({"id": 0, "method": "initialize", "params": {
                "clientInfo": {"name": "bb_provider_limits", "version": "1.0"},
                "capabilities": {"experimentalApi": True},
            }})
            receive(0)
            send({"method": "initialized"})
            yield call
        finally:
            process.kill()


def read_codex_limits():
    with codex_session() as call:
        profile = call("account/read", {"refreshToken": False}).get("account")
        result = call("account/rateLimits/read")

    buckets = result.get("rateLimitsByLimitId") or {"codex": result.get("rateLimits")}
    limits = []
    for key, bucket in buckets.items():
        if not bucket:
            continue
        windows = []
        for name in ("primary", "secondary"):
            window = bucket.get(name)
            if window and window.get("usedPercent") is not None:
                windows.append({
                    "name": name,
                    "usedPercent": window["usedPercent"],
                    "durationMins": window.get("windowDurationMins"),
                    "resetsAt": window.get("resetsAt"),
                })
        if windows:
            limits.append({
                "id": key,
                "name": bucket.get("limitName") or ("Codex" if key == "codex" else key),
                "windows": windows,
            })
    limits.sort(key=lambda limit: (limit["id"] != "codex", limit["id"]))

    summary = result.get("rateLimitResetCredits")
    resets = None
    if summary is not None:
        resets = {
            "availableCount": summary["availableCount"],
            "credits": [
                {"expiresAt": credit.get("expiresAt")}
                for credit in (summary.get("credits") or [])
                if credit.get("status") == "available"
            ],
        }

    return {
        "updatedAt": datetime.now(timezone.utc).isoformat(),
        "limits": limits,
        "account": {"type": profile["type"], "email": profile.get("email")} if profile else None,
        "resets": resets,
    }


@contextmanager
def kimi_server():
    command = ["kimi", "web", "--port", "0", "--json"]
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          text=True, env=_augmented_env()) as process, selectors.DefaultSelector() as selector:
        try:
            selector.register(process.stdout, selectors.EVENT_READ)
            if not selector.select(20):
                raise RuntimeError("Kimi Code не запустил локальный сервер за 20 секунд.")
            line = process.stdout.readline()
            if not line:
                raise RuntimeError("Kimi Code завершился до запуска локального сервера.")
            ready = json.loads(line)
            origin = ready["origin"]
            token = ready["token"]
            parsed = urlsplit(origin)
            if (parsed.scheme != "http" or parsed.hostname not in ("127.0.0.1", "::1")
                    or not isinstance(token, str) or not token):
                raise RuntimeError("Kimi Code вернул некорректные параметры локального сервера.")
            yield origin, token
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


def kimi_request(origin, token, path):
    request = Request(origin + path, headers={
        "Authorization": f"Bearer {token}",
        "Accept": "application/json",
    })
    with urlopen(request, timeout=15) as response:
        return json.load(response)


def kimi_result(envelope, failure_message):
    if envelope.get("code") != 0:
        raise RuntimeError("Локальный сервер Kimi Code не подтвердил запрос.")
    result = envelope.get("data") or {}
    if result.get("kind") != "ok":
        message = str(result.get("message", "")).lower()
        if any(word in message for word in ("token", "auth", "login", "401")):
            raise RuntimeError("Вход в Kimi Code недоступен. Выполните вход командой kimi login.")
        raise RuntimeError(failure_message)
    return result


def read_kimi_account(result):
    profile = result.get("userInfo")
    if not isinstance(profile, dict):
        raise ValueError("Invalid Kimi profile")

    def text_field(key):
        value = profile.get(key)
        return value if isinstance(value, str) and value else None

    account = {
        "name": text_field("nickname"),
        "login": text_field("username"),
        "email": text_field("email"),
        "plan": text_field("userLevelName"),
        "userId": text_field("userId"),
        "region": {"REGION_OVERSEA": "Международный"}.get(text_field("region"), text_field("region")),
        "status": {"USER_STATUS_NORMAL": "Активна"}.get(text_field("status"), text_field("status")),
        "bio": text_field("bio"),
        "createdAt": text_field("createdTime"),
        "lastLoginAt": text_field("lastLoginTime"),
    }
    phone = profile.get("phone")
    if isinstance(phone, dict):
        account["phone"] = "".join(part for part in (phone.get("countryCode"), phone.get("number"))
                                   if isinstance(part, str)) or None
    return {key: value for key, value in account.items() if value is not None}


def read_kimi_limits():
    try:
        with kimi_server() as (origin, token):
            usage_envelope = kimi_request(origin, token, "/api/v1/oauth/usage")
            account = None
            account_error = None
            try:
                profile_envelope = kimi_request(origin, token, "/api/v1/oauth/userinfo")
                account = read_kimi_account(kimi_result(
                    profile_envelope, "Kimi Code не смог получить данные учётной записи."))
            except RuntimeError as error:
                account_error = str(error)
            except HTTPError as error:
                account_error = ("Вход в Kimi Code недоступен. Выполните вход командой kimi login."
                                 if error.code in (401, 403)
                                 else "Локальный сервер Kimi Code вернул ошибку при чтении учётной записи.")
            except (OSError, ValueError, TypeError, KeyError):
                account_error = "Не удалось получить данные учётной записи от Kimi Code."
    except HTTPError as error:
        if error.code in (401, 403):
            raise RuntimeError("Вход в Kimi Code недоступен. Выполните вход командой kimi login.") from None
        raise RuntimeError("Локальный сервер Kimi Code вернул ошибку при чтении лимитов.") from None
    except RuntimeError:
        raise
    except (URLError, OSError) as error:
        raise RuntimeError("Локальный сервер Kimi Code недоступен. Проверьте, что kimi web "
                           "запускается и отвечает.") from error
    except (ValueError, TypeError, KeyError) as error:
        raise RuntimeError("Kimi Code вернул некорректный ответ при чтении лимитов.") from error

    result = kimi_result(usage_envelope, "Kimi Code не смог получить данные о лимитах.")
    usages = (result.get("quota") or {}).get("usages") or {}
    windows = []
    month_window = None
    for key, label in (("limit5h", "Окно · 5 ч"), ("limit7d", "Окно · 7 дн."),
                       ("monthTotal", "Месячный лимит")):
        entry = usages.get(key)
        if not isinstance(entry, dict) or entry.get("usedRatio") is None:
            continue
        ratio = float(entry["usedRatio"])
        if not math.isfinite(ratio):
            raise ValueError("Invalid Kimi usage ratio")
        window = {
            "label": label,
            "usedPercent": max(0, min(100, ratio * 100)),
            "resetsAt": entry.get("resetAt") if isinstance(entry.get("resetAt"), str) else None,
        }
        windows.append(window)
        if key == "monthTotal":
            month_window = window

    month_code = usages.get("monthCode")
    if month_window is not None and isinstance(month_code, dict) and month_code.get("usedRatio") is not None:
        code_ratio = float(month_code["usedRatio"])
        if not math.isfinite(code_ratio):
            raise ValueError("Invalid Kimi Code usage ratio")
        month_window["codeUsedPercent"] = max(0, min(100, code_ratio * 100))

    return {
        "updatedAt": datetime.now(timezone.utc).isoformat(),
        "limits": ([{"id": "kimi", "name": "Kimi Code", "windows": windows}] if windows else []),
        "account": account,
        "accountError": account_error,
    }


def consume_reset(key):
    with codex_session() as call:
        result = call("account/rateLimitResetCredit/consume", {"idempotencyKey": key})
    outcome = result.get("outcome")
    if outcome not in ("reset", "alreadyRedeemed", "nothingToReset", "noCredit"):
        raise RuntimeError("Codex не подтвердил результат сброса.")
    return {"outcome": outcome}


def read_antigravity_limits():
    return read_agy_limits(_augmented_env())


PROVIDERS = (
    ("codex", "Codex", read_codex_limits),
    ("kimi", "Kimi Code", read_kimi_limits),
    ("agy", "Antigravity", read_antigravity_limits),
)


def read_all_limits():
    settings = read_settings()

    def read_provider(provider):
        provider_id, name, reader = provider
        if not settings.get(provider_id, True):
            return {"id": provider_id, "name": name, "enabled": False}
        try:
            snapshot = reader()
            return {"id": provider_id, "name": name, "enabled": True, **snapshot, "error": None}
        except RuntimeError as error:
            return {"id": provider_id, "name": name, "enabled": True, "error": str(error)}
        except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
            return {"id": provider_id, "name": name, "enabled": True,
                    "error": f"Не удалось получить данные от {name}."}

    with ThreadPoolExecutor(max_workers=len(PROVIDERS)) as executor:
        snapshots = list(executor.map(read_provider, PROVIDERS))
    return {"updatedAt": datetime.now(timezone.utc).isoformat(), "providers": snapshots}


SETTINGS_FILE = Path(__file__).resolve().parent / "provider-settings.json"
SETTINGS_LOCK = threading.Lock()
PROVIDER_IDS = tuple(provider_id for provider_id, _, _ in PROVIDERS)


def read_settings():
    try:
        saved = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        saved = {}
    if not isinstance(saved, dict):
        saved = {}
    return {provider_id: saved.get(provider_id) is not False for provider_id in PROVIDER_IDS}


def set_provider_enabled(provider_id, enabled):
    with SETTINGS_LOCK:
        settings = read_settings()
        settings[provider_id] = enabled
        temporary = SETTINGS_FILE.with_suffix(".tmp")
        temporary.write_text(json.dumps(settings, ensure_ascii=False, indent=2), encoding="utf-8")
        temporary.replace(SETTINGS_FILE)
        return settings


class DashboardHandler(BaseHTTPRequestHandler):
    def send_data(self, status, content_type, body):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy",
                         "default-src 'none'; script-src 'self'; style-src 'self'; "
                         "connect-src 'self'; base-uri 'none'; frame-ancestors 'none'")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/api/health":
            self.send_json(HTTPStatus.OK, {"status": "ok"})
            return
        if path == "/api/limits":
            self.send_json(HTTPStatus.OK, read_all_limits())
            return
        asset = self.server.assets.get(path)
        if asset:
            self.send_data(HTTPStatus.OK, *asset)
        else:
            self.send_data(HTTPStatus.NOT_FOUND, "text/plain", b"Not found")

    def send_json(self, status, data):
        self.send_data(status, "application/json; charset=utf-8",
                       json.dumps(data, ensure_ascii=False).encode())

    def do_POST(self):
        path = urlsplit(self.path).path
        # A browser cannot send this custom header cross-origin without a
        # successful CORS preflight. The BB proxy enforces the same boundary.
        if (self.headers.get("Sec-Fetch-Site") not in (None, "same-origin")
                or self.headers.get_content_type() != "application/json"):
            self.send_json(HTTPStatus.FORBIDDEN, {"error": "Откройте дашборд для выполнения этого действия."})
            return
        if path == "/api/providers":
            self.toggle_provider()
            return
        if path != "/api/reset":
            self.send_json(HTTPStatus.NOT_FOUND, {"error": "Действие не найдено."})
            return
        if not self.headers.get("X-Codex-Reset-Id"):
            self.send_json(HTTPStatus.FORBIDDEN, {"error": "Откройте дашборд для сброса лимита."})
            return
        key = self.headers["X-Codex-Reset-Id"]
        try:
            parsed = UUID(key)
            if parsed.version != 4 or str(parsed) != key:
                raise ValueError
        except ValueError:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Некорректный идентификатор сброса."})
            return
        try:
            result = consume_reset(key)
        except (RuntimeError, OSError, ValueError, TypeError, KeyError):
            self.send_json(HTTPStatus.BAD_GATEWAY, {
                "error": "Codex не подтвердил результат. Повторите тот же запрос сброса.",
            })
        else:
            self.send_json(HTTPStatus.OK, result)

    def toggle_provider(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if not 0 < length <= 4096:
                raise ValueError
            payload = json.loads(self.rfile.read(length))
            provider_id = payload["id"]
            enabled = payload["enabled"]
            if provider_id not in PROVIDER_IDS or not isinstance(enabled, bool):
                raise ValueError
        except (ValueError, TypeError, KeyError):
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Некорректный запрос переключения адаптера."})
            return
        try:
            settings = set_provider_enabled(provider_id, enabled)
        except OSError:
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR,
                           {"error": "Не удалось сохранить настройки адаптеров."})
            return
        self.send_json(HTTPStatus.OK, {"providers": settings})

    def do_HEAD(self):
        if urlsplit(self.path).path == "/api/limits":
            self.send_response(HTTPStatus.METHOD_NOT_ALLOWED)
            self.send_header("Allow", "GET")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self.do_GET()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--check", action="store_true", help="Read quotas once and exit")
    args = parser.parse_args()
    if args.check:
        snapshot = read_all_limits()
        printable = {
            "updatedAt": snapshot["updatedAt"],
            "providers": [
                {key: provider[key] for key in ("id", "enabled", "updatedAt", "limits", "error") if key in provider}
                for provider in snapshot["providers"]
            ],
        }
        print(json.dumps(printable, ensure_ascii=False, indent=2))
        if any(provider.get("error") for provider in snapshot["providers"]):
            raise SystemExit(1)
        return

    directory = Path(__file__).resolve().parent
    with ThreadingHTTPServer(("127.0.0.1", args.port), DashboardHandler) as server:
        server.assets = {
            "/": ("text/html; charset=utf-8", (directory / "index.html").read_bytes()),
            "/style.css": ("text/css; charset=utf-8", (directory / "style.css").read_bytes()),
            "/app.js": ("text/javascript; charset=utf-8", (directory / "app.js").read_bytes()),
        }
        print(f"Provider limits dashboard listening on http://127.0.0.1:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
