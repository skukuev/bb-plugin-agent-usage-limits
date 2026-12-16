import { fileURLToPath } from "node:url";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { providerAccounts } from "./provider-accounts";
import { accountKey, providerContract, providerId, resetKey } from "./provider-contract";
import type { Provider, RefreshPolicy } from "../ui/limits-client";
import { codexReset } from "./codex-reset";
import { registerWorker } from "./limits-process";
import { reminderSettingsSchema, subscriptionStore, subscriptionUpdateSchema, type SubscriptionOptions } from "./subscriptions";

const pluginDir = fileURLToPath(new URL("../", import.meta.url));
const resetBody = z.strictObject({ accountId: accountKey.optional() });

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

export function registerUsageLimits(
  bb: BbPluginApi,
  request: (path: string, options?: RequestInit) => Promise<Response>,
  subscriptionOptions?: SubscriptionOptions,
) {
  const host = bb.hosts.experimental_client({ contract: providerContract });
  const providers = new Map(providerId.options.map((id) => [id, providerAccounts(bb, host, id)]));
  const subscriptions = subscriptionStore(bb, async () => {
    const response = await request("/api/providers");
    if (!response.ok) return [];
    const data: { providers?: Array<{ id: string; name: string; enabled: boolean }> } = await response.json();
    return data.providers ?? [];
  }, subscriptionOptions);
  const reset = codexReset(bb, host);
  subscriptions.start();
  bb.onDispose(() => {
    subscriptions.dispose();
    providers.forEach((provider) => provider.cancel());
  });
  const forward = async (path: string, options?: RequestInit) =>
    dashboardResponse(await request(path, options));

  const routes = ["/api/limits", "/api/providers", ...providerId.options.map((id) => `/api/limits/${id}`)];
  for (const path of routes) {
    bb.http.route("GET", path, async (context) => {
      try {
        const response = await request("/api/providers");
        if (!response.ok) return dashboardResponse(response);
        const data: { providers: Provider[]; refreshPolicy: RefreshPolicy } = await response.json();
        const caller = bb.http.experimental_caller(context);
        let machines: ReturnType<typeof bb.sdk.hosts.list> | undefined;
        const options = {
          policy: data.refreshPolicy,
          serverHostId: caller.kind === "owner" ? caller.serverHostId : null,
          listHosts: () => machines ??= bb.sdk.hosts.list(),
        };
        if (path === "/api/providers" || path === "/api/limits") {
          const listing = await Promise.all(data.providers.map(async (entry) => {
            const id = providerId.safeParse(entry.id);
            const service = id.success ? providers.get(id.data) : undefined;
            if (!service) return entry;
            try {
              const current = path === "/api/providers" ? await service.current(entry, options) : await service.refresh(entry, options);
              return await subscriptions.attachToProvider(current);
            } catch {
              return { ...entry, error: "The dashboard server is unavailable." };
            }
          }));
          if (path === "/api/providers") {
            const summary = await subscriptions.buildConfig(listing);
            return dashboardResponse(Response.json({ ...data, providers: listing, subscriptions: summary }));
          }
          return dashboardResponse(Response.json({ updatedAt: new Date().toISOString(), providers: listing }));
        }
        const id = providerId.parse(path.slice("/api/limits/".length));
        const provider = data.providers.find((entry) => entry.id === id);
        if (!provider) return jsonError(404, "Провайдер не найден.");
        const target = context.req.query("account");
        if (target !== undefined && !accountKey.safeParse(target).success) return jsonError(400, "Invalid account.");
        const result = await providers.get(id)!.refresh(provider, { ...options, target, mode: context.req.query("mode") });
        return dashboardResponse(Response.json(await subscriptions.attachToProvider(result)));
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
      let disabled: unknown;
      try {
        body = await context.req.text();
        const payload = JSON.parse(body);
        if (typeof payload !== "object" || payload === null) throw new Error();
        if (path === "/api/providers" && payload.enabled === false) disabled = payload.id;
      } catch {
        return jsonError(400, "Invalid settings update.");
      }
      try {
        const result = await forward(path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        });
        const id = providerId.safeParse(disabled);
        if (result.ok && id.success) providers.get(id.data)?.cancel();
        if (result.ok && path === "/api/providers" && !id.success) subscriptions.checkDue();
        return result;
      } catch {
        return jsonError(503, "The dashboard server is unavailable. Try saving again.");
      }
    });
  }

  bb.http.route("POST", "/api/subscriptions", async (context) => {
    const fetchSite = context.req.header("Sec-Fetch-Site");
    if (fetchSite && fetchSite !== "same-origin") {
      return jsonError(403, "Open the plugin settings to change options.");
    }
    const parsed = subscriptionUpdateSchema.safeParse(await context.req.json().catch(() => undefined));
    if (!parsed.success) return jsonError(400, "Invalid subscription update.");
    const subscription = await subscriptions.saveSubscription(parsed.data);
    return dashboardResponse(Response.json({ subscription }));
  });

  bb.http.route("POST", "/api/subscription-reminders", async (context) => {
    const fetchSite = context.req.header("Sec-Fetch-Site");
    if (fetchSite && fetchSite !== "same-origin") {
      return jsonError(403, "Open the plugin settings to change options.");
    }
    const parsed = reminderSettingsSchema.safeParse(await context.req.json().catch(() => undefined));
    if (!parsed.success) return jsonError(400, "Invalid reminder settings.");
    const result = await subscriptions.saveReminderSettings(parsed.data);
    return dashboardResponse(Response.json(result));
  });

  bb.http.route("POST", "/api/reset", async (context) => {
    const key = context.req.header("X-Codex-Reset-Id");
    const fetchSite = context.req.header("Sec-Fetch-Site");
    if (!key || (fetchSite && fetchSite !== "same-origin")) {
      return jsonError(403, "Откройте дашборд для сброса лимита.");
    }
    if (!resetKey.safeParse(key).success) return jsonError(400, "Invalid reset key.");
    const body = resetBody.safeParse(await context.req.json().catch(() => undefined));
    if (!body.success) return jsonError(400, "Invalid account.");
    const { accountId } = body.data;
    try {
      const response = await request("/api/providers");
      if (!response.ok) return dashboardResponse(response);
      const data: { providers: Provider[]; refreshPolicy: RefreshPolicy } = await response.json();
      const codex = data.providers.find(({ id }) => id === "codex");
      if (!codex?.enabled) return jsonError(409, "Адаптер Codex отключён.");
      const caller = bb.http.experimental_caller(context);
      const result = await reset(key.toLowerCase(), accountId, () => providers.get("codex")!.lastQuotaSource(codex, {
        policy: data.refreshPolicy,
        serverHostId: caller.kind === "owner" ? caller.serverHostId : null,
        target: accountId,
      }));
      if ("conflict" in result) return jsonError(409, "Reset key is assigned to another account.");
      return dashboardResponse(Response.json(result));
    } catch {
      return jsonError(503, "Сервер дашборда не подтвердил результат. Повторите тот же запрос сброса.");
    }
  });
}
