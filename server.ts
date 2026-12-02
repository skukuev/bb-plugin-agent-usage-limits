import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  experimental_execHostFile,
  experimental_spawnHostProcess,
} from "@get-bb/plugin-sdk/process";

const dashboard = "http://127.0.0.1:8765";
const dashboardPort = 8765;

const dir = dirname(fileURLToPath(import.meta.url));
const pluginDir = existsSync(join(dir, "package.json")) ? dir : join(dir, "..");
const dashboardScript = join(pluginDir, "dashboard.py");

let starting: Promise<void> | null = null;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function isDashboardUp() {
  try {
    const response = await fetch(dashboard + "/api/health", {
      method: "GET",
      signal: AbortSignal.timeout(2_000),
    });
    response.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

async function waitUntilUp(deadlineMs: number) {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    if (await isDashboardUp()) return true;
    await sleep(250);
  }
  return await isDashboardUp();
}

async function findPython(): Promise<string> {
  try {
    const { stdout } = await experimental_execHostFile(
      "which",
      ["python3"],
      { encoding: "utf8", timeout: 5_000 },
    );
    const found = stdout.trim();
    if (found) return found;
  } catch {
    // fall through to default name
  }
  return "python3";
}

async function startDashboard(): Promise<void> {
  const python = await findPython();
  const child = experimental_spawnHostProcess(python, [
    dashboardScript,
    "--port",
    String(dashboardPort),
  ], {
    cwd: pluginDir,
    stdio: ["ignore", "ignore", "ignore"],
    detached: true,
  });
  child.on("error", () => {});
  child.unref();
  await waitUntilUp(10_000);
}

async function ensureDashboard() {
  if (await isDashboardUp()) return;
  if (!existsSync(dashboardScript)) return;
  starting ??= startDashboard().finally(() => {
    starting = null;
  });
  await starting;
}

async function forward(path: string, options?: RequestInit) {
  await ensureDashboard();
  const response = await fetch(dashboard + path, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(55_000),
  });
  return new Response(response.body, {
    status: response.status,
    headers: {
      "Content-Type": response.headers.get("Content-Type") ?? "text/plain",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; " +
        "connect-src 'self'; base-uri 'none'; frame-ancestors 'self'",
    },
  });
}

function jsonError(status: number, error: string) {
  return Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
}

export default function activate(bb: BbPluginApi) {
  const routes = {
    "/dashboard": "/",
    "/app.js": "/app.js",
    "/style.css": "/style.css",
    "/api/limits": "/api/limits",
  };

  for (const [path, upstreamPath] of Object.entries(routes)) {
    bb.http.route("GET", path, async () => {
      try {
        return await forward(upstreamPath);
      } catch {
        if (path === "/api/limits") {
          return jsonError(503, "Сервер дашборда недоступен.");
        }
        return new Response("Сервер дашборда недоступен. Обновите страницу после его запуска.", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
        });
      }
    });
  }

  bb.http.route("POST", "/api/providers", async (context) => {
    const fetchSite = context.req.header("Sec-Fetch-Site");
    if (fetchSite && fetchSite !== "same-origin") {
      return jsonError(403, "Откройте дашборд для переключения адаптеров.");
    }
    let body: string;
    try {
      body = await context.req.text();
      const payload = JSON.parse(body);
      if (typeof payload !== "object" || payload === null) throw new Error();
    } catch {
      return jsonError(400, "Некорректный запрос переключения адаптера.");
    }
    try {
      return await forward("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
    } catch {
      return jsonError(503, "Сервер дашборда недоступен. Повторите переключение адаптера.");
    }
  });

  bb.http.route("POST", "/api/reset", async (context) => {
    const key = context.req.header("X-Codex-Reset-Id");
    const fetchSite = context.req.header("Sec-Fetch-Site");
    if (!key || (fetchSite && fetchSite !== "same-origin")) {
      return jsonError(403, "Откройте дашборд для сброса лимита.");
    }
    try {
      return await forward("/api/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Codex-Reset-Id": key },
        body: "{}",
      });
    } catch {
      return jsonError(503, "Сервер дашборда не подтвердил результат. Повторите тот же запрос сброса.");
    }
  });
}
