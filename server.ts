import type { BbPluginApi } from "@get-bb/plugin-sdk";

const dashboard = "http://127.0.0.1:8765";

async function forward(path: string, options?: RequestInit) {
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
