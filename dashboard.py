"""Serve the signed-in Codex account's quota windows on the local BB host."""

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import selectors
import subprocess
from time import monotonic
from urllib.parse import urlsplit
from uuid import UUID


@contextmanager
def codex_session():
    command = ["codex", "app-server", "--listen", "stdio://"]
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL) as process, selectors.DefaultSelector() as selector:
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
                        raise RuntimeError("Codex вернул ошибку при обработке запроса.")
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
                "clientInfo": {"name": "bb_codex_limits", "version": "1.0"},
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


def consume_reset(key):
    with codex_session() as call:
        result = call("account/rateLimitResetCredit/consume", {"idempotencyKey": key})
    outcome = result.get("outcome")
    if outcome not in ("reset", "alreadyRedeemed", "nothingToReset", "noCredit"):
        raise RuntimeError("Codex не подтвердил результат сброса.")
    return {"outcome": outcome}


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
        if path == "/api/limits":
            status = HTTPStatus.OK
            try:
                snapshot = {**read_codex_limits(), "error": None}
            except RuntimeError as error:
                snapshot = {"error": str(error)}
                status = HTTPStatus.BAD_GATEWAY
            except (OSError, ValueError, TypeError, KeyError):
                snapshot = {"error": "Не удалось получить данные от Codex App Server."}
                status = HTTPStatus.BAD_GATEWAY
            self.send_json(status, snapshot)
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
        if urlsplit(self.path).path != "/api/reset":
            self.send_json(HTTPStatus.NOT_FOUND, {"error": "Действие не найдено."})
            return
        # A browser cannot send this custom header cross-origin without a
        # successful CORS preflight. The BB proxy enforces the same boundary.
        if (self.headers.get("Sec-Fetch-Site") not in (None, "same-origin")
                or self.headers.get_content_type() != "application/json"
                or not self.headers.get("X-Codex-Reset-Id")):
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
    parser.add_argument("--check", action="store_true", help="Read quota once and exit")
    args = parser.parse_args()
    if args.check:
        try:
            snapshot = read_codex_limits()
            print(json.dumps({key: snapshot[key] for key in ("updatedAt", "limits")},
                             ensure_ascii=False, indent=2))
        except (RuntimeError, OSError, ValueError, TypeError, KeyError) as error:
            parser.exit(1, f"{error}\n")
        return

    directory = Path(__file__).resolve().parent
    with ThreadingHTTPServer(("127.0.0.1", args.port), DashboardHandler) as server:
        server.assets = {
            "/": ("text/html; charset=utf-8", (directory / "index.html").read_bytes()),
            "/style.css": ("text/css; charset=utf-8", (directory / "style.css").read_bytes()),
            "/app.js": ("text/javascript; charset=utf-8", (directory / "app.js").read_bytes()),
        }
        print(f"Codex dashboard listening on http://127.0.0.1:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
