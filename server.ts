import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { registerWorker } from "./worker";

const dir = dirname(fileURLToPath(import.meta.url));
const pluginDir = existsSync(join(dir, "package.json")) ? dir : join(dir, "..");
function dashboardResponse(response: Response) {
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
  const request = registerWorker(bb, pluginDir);
  const forward = async (path: string, options?: RequestInit) =>
    dashboardResponse(await request(path, options));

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
