import { fileURLToPath } from "node:url";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { registerWorker } from "./limits-process";

const pluginDir = fileURLToPath(new URL("../", import.meta.url));

function dashboardResponse(response: Response) {
  return new Response(response.body, {
    status: response.status,
    headers: {
      "Content-Type": response.headers.get("Content-Type") ?? "text/plain",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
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

  const routes = ["/api/limits", "/api/providers", "/api/limits/codex", "/api/limits/kimi", "/api/limits/agy"];

  for (const path of routes) {
    bb.http.route("GET", path, async (context) => {
      const mode = context.req.query("mode");
      const suffix = path.startsWith("/api/limits/") && (mode === "automatic" || mode === "retry")
        ? `?mode=${mode}` : "";
      try {
        return await forward(path + suffix);
      } catch {
        return jsonError(503, "The dashboard server is unavailable.");
      }
    });
  }

  for (const path of ["/api/providers", "/api/refresh-policy", "/api/dashboard-language", "/api/provider-order"]) {
    bb.http.route("POST", path, async (context) => {
      const fetchSite = context.req.header("Sec-Fetch-Site");
      if (fetchSite && fetchSite !== "same-origin") {
        return jsonError(403, "Open the plugin settings to change options.");
      }
      let body: string;
      try {
        body = await context.req.text();
        const payload = JSON.parse(body);
        if (typeof payload !== "object" || payload === null) throw new Error();
      } catch {
        return jsonError(400, "Invalid settings update.");
      }
      try {
        return await forward(path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        });
      } catch {
        return jsonError(503, "The dashboard server is unavailable. Try saving again.");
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
