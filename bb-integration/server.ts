import { fileURLToPath } from "node:url";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { antigravityAccounts } from "./antigravity";
import type { Provider, RefreshPolicy } from "../ui/limits-client";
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
  registerUsageLimits(bb, registerWorker(bb, pluginDir));
}

export function registerUsageLimits(bb: BbPluginApi, request: (path: string, options?: RequestInit) => Promise<Response>) {
  const antigravity = antigravityAccounts(bb);
  bb.onDispose(antigravity.cancel);
  const forward = async (path: string, options?: RequestInit) =>
    dashboardResponse(await request(path, options));

  const routes = ["/api/limits", "/api/providers", "/api/limits/codex", "/api/limits/kimi", "/api/limits/agy"];

  for (const path of routes) {
    bb.http.route("GET", path, async (context) => {
      const mode = context.req.query("mode");
      const suffix = path.startsWith("/api/limits/") && (mode === "automatic" || mode === "retry")
        ? `?mode=${mode}` : "";
      try {
        if (path === "/api/providers" || path === "/api/limits/agy" || path === "/api/limits") {
          const response = await request("/api/providers");
          if (!response.ok) return dashboardResponse(response);
          const data: { providers: Provider[]; refreshPolicy: RefreshPolicy } = await response.json();
          const caller = bb.http.experimental_caller(context);
          const options = { policy: data.refreshPolicy, serverHostId: caller.kind === "owner" ? caller.serverHostId : null };
          const provider = data.providers.find(({ id }) => id === "agy");
          if (path === "/api/limits/agy") {
            if (!provider) return jsonError(404, "Провайдер не найден.");
            const target = context.req.query("account");
            if (target !== undefined && !/^[a-f0-9]{64}$/.test(target)) return jsonError(400, "Invalid account.");
            return dashboardResponse(Response.json(await antigravity.refresh(provider, { ...options, mode, target })));
          }
          if (path === "/api/providers") {
            if (provider?.enabled) {
              const current = await antigravity.current(provider, options);
              data.providers = data.providers.map((entry) => entry === provider ? current : entry);
            }
            return dashboardResponse(Response.json(data));
          }
          const providers = await Promise.all(data.providers.map(async (entry) => {
            if (entry.id === "agy") return antigravity.refresh(entry, options);
            const result = await request(`/api/limits/${encodeURIComponent(entry.id)}`);
            return result.ok ? result.json() : entry;
          }));
          return dashboardResponse(Response.json({ updatedAt: new Date().toISOString(), providers }));
        }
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
      let disableAntigravity = false;
      try {
        body = await context.req.text();
        const payload = JSON.parse(body);
        if (typeof payload !== "object" || payload === null) throw new Error();
        disableAntigravity = path === "/api/providers" && payload.id === "agy" && payload.enabled === false;
      } catch {
        return jsonError(400, "Invalid settings update.");
      }
      try {
        const result = await forward(path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        });
        if (result.ok && disableAntigravity) antigravity.cancel();
        return result;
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
