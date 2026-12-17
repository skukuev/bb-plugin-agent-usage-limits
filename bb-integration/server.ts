import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { bbSdkProviderAccounts } from "./bb-sdk-adapter";
import { BB_SDK_PROFILES } from "./bb-sdk-profiles";
import { codexReset } from "./codex-reset";
import { providerAccounts } from "./provider-accounts";
import { accountKey, hostProviderId, providerContract, providerId, resetKey, sdkProviderId, type ProviderId } from "./provider-contract";
import {
  dashboardLanguageSchema,
  providerOrderSchema,
  providerToggleSchema,
  refreshPolicyUpdateSchema,
  settingsStore,
  type SettingsStoreOptions,
} from "./settings-store";
import { reminderSettingsSchema, subscriptionStore, subscriptionUpdateSchema, type SubscriptionOptions } from "./subscriptions";

const pluginDir = fileURLToPath(new URL("../", import.meta.url));
const resetBody = z.strictObject({ accountId: accountKey.optional() });

export type UsageLimitsOptions = SettingsStoreOptions & {
  subscriptions?: SubscriptionOptions;
};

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

function jsonOk(data: unknown) {
  return dashboardResponse(Response.json(data));
}

function sameOrigin(header: string | undefined) {
  return !header || header === "same-origin";
}

const bbCatalogIds: Record<ProviderId, string> = {
  codex: "codex",
  kimi: "acp-kimi-code",
  agy: "acp-antigravity",
  "claude-code": "claude-code",
  "acp-opencode": "acp-opencode",
};

export default function activate(bb: BbPluginApi) {
  registerUsageLimits(bb, { legacySettingsPath: join(pluginDir, "provider-settings.json") });
}

export function registerUsageLimits(bb: BbPluginApi, options: UsageLimitsOptions = {}) {
  const host = bb.hosts.experimental_client({ contract: providerContract });
  const settings = settingsStore(bb, options);
  const hostProviders = new Map(hostProviderId.options.map((id) => [id, providerAccounts(bb, host, id)]));
  const providers = new Map<ProviderId, Pick<ReturnType<typeof providerAccounts>, "current" | "refresh" | "cancel">>([
    ...hostProviders,
    ...sdkProviderId.options.map((id) => [id, bbSdkProviderAccounts(bb, BB_SDK_PROFILES[id])] as const),
  ]);
  const subscriptions = subscriptionStore(bb, async () => (await settings.snapshot()).providers, options.subscriptions);
  const reset = codexReset(bb, host);
  subscriptions.start();
  bb.onDispose(() => {
    subscriptions.dispose();
    providers.forEach((provider) => provider.cancel());
  });

  function postSettings<T extends z.ZodType>(
    path: string,
    schema: T,
    invalidError: string,
    saveError: string,
    handle: (data: z.output<T>) => Promise<unknown>,
  ) {
    bb.http.route("POST", path, async (context) => {
      if (!sameOrigin(context.req.header("Sec-Fetch-Site"))) {
        return jsonError(403, "Open the plugin settings to change options.");
      }
      const parsed = schema.safeParse(await context.req.json().catch(() => undefined));
      if (!parsed.success) return jsonError(400, invalidError);
      try {
        return jsonOk(await handle(parsed.data));
      } catch {
        return jsonError(500, saveError);
      }
    });
  }

  const routes = ["/api/limits", "/api/providers", ...providerId.options.map((id) => `/api/limits/${id}`)];
  for (const path of routes) {
    bb.http.route("GET", path, async (context) => {
      try {
        const data = await settings.snapshot();
        let machines: ReturnType<typeof bb.sdk.hosts.list> | undefined;
        const pollOptions = {
          policy: data.refreshPolicy,
          listHosts: () => machines ??= bb.sdk.hosts.list(),
        };
        if (path === "/api/providers" || path === "/api/limits") {
          const listing = await Promise.all(data.providers.map(async (entry) => {
            const service = providers.get(entry.id)!;
            try {
              const current = path === "/api/providers"
                ? await service.current(entry, pollOptions)
                : await service.refresh(entry, pollOptions);
              return await subscriptions.attachToProvider(current);
            } catch {
              return { ...entry, error: "The dashboard server is unavailable." };
            }
          }));
          if (path === "/api/providers") {
            const [summary, catalogEntries] = await Promise.all([
              subscriptions.buildConfig(listing),
              bb.sdk.providers?.catalog?.().catch(() => []) ?? Promise.resolve([]),
            ]);
            const catalogById = new Map(catalogEntries.map((entry) => [entry.id, entry]));
            const enriched = listing.map((entry) => {
              const id = providerId.safeParse(entry.id);
              const bbEntry = id.success ? catalogById.get(bbCatalogIds[id.data]) : undefined;
              const disabledInBb = bbEntry !== undefined && (!bbEntry.enabled || !bbEntry.pluginEnabled);
              return disabledInBb ? { ...entry, noSubs: true } : entry;
            });
            const catalog = catalogEntries.map((entry) => ({
              id: entry.id,
              displayName: entry.displayName,
              logoUrl: entry.logoUrl ?? entry.info?.logoUrl ?? null,
              ...(entry.info?.icon ? { icon: entry.info.icon } : {}),
              ...(entry.info?.strings?.iconTint ? { strings: { iconTint: entry.info.strings.iconTint } } : {}),
            }));
            return jsonOk({ ...data, providers: enriched, subscriptions: summary, catalog });
          }
          return jsonOk({ updatedAt: new Date().toISOString(), providers: listing });
        }
        const id = providerId.parse(path.slice("/api/limits/".length));
        const provider = data.providers.find((entry) => entry.id === id);
        if (!provider) return jsonError(404, "Провайдер не найден.");
        const target = context.req.query("account");
        if (target !== undefined && !accountKey.safeParse(target).success) return jsonError(400, "Invalid account.");
        const result = await providers.get(id)!.refresh(provider, { ...pollOptions, target, mode: context.req.query("mode") });
        return jsonOk(await subscriptions.attachToProvider(result));
      } catch {
        return jsonError(503, "The dashboard server is unavailable.");
      }
    });
  }

  postSettings("/api/providers", providerToggleSchema, "Invalid provider toggle request.", "Could not save provider settings.", async (data) => {
    const result = await settings.toggleProvider(data);
    if (!data.enabled) providers.get(data.id)?.cancel();
    else subscriptions.checkDue();
    return result;
  });
  postSettings("/api/refresh-policy", refreshPolicyUpdateSchema, "Enter a non-negative whole number of seconds or leave the field blank.", "Could not save the refresh intervals.", settings.updateRefreshPolicy);
  postSettings("/api/dashboard-language", dashboardLanguageSchema, "Choose a supported dashboard language.", "Could not save the dashboard language.", settings.updateDashboardLanguage);
  postSettings("/api/provider-order", providerOrderSchema, "Invalid provider order.", "Could not save the provider order.", settings.updateProviderOrder);
  postSettings("/api/subscriptions", subscriptionUpdateSchema, "Invalid subscription update.", "Could not save subscription.", async (data) => ({ subscription: await subscriptions.saveSubscription(data) }));
  postSettings("/api/subscription-reminders", reminderSettingsSchema, "Invalid reminder settings.", "Could not save reminder settings.", subscriptions.saveReminderSettings);

  bb.http.route("POST", "/api/reset", async (context) => {
    const key = context.req.header("X-Codex-Reset-Id");
    if (!key || !sameOrigin(context.req.header("Sec-Fetch-Site"))) {
      return jsonError(403, "Откройте дашборд для сброса лимита.");
    }
    if (!resetKey.safeParse(key).success) return jsonError(400, "Invalid reset key.");
    const body = resetBody.safeParse(await context.req.json().catch(() => undefined));
    if (!body.success) return jsonError(400, "Invalid account.");
    const { accountId } = body.data;
    try {
      const data = await settings.snapshot();
      const codex = data.providers.find(({ id }) => id === "codex");
      if (!codex?.enabled) return jsonError(409, "Адаптер Codex отключён.");
      const result = await reset(key.toLowerCase(), accountId, () => hostProviders.get("codex")!.lastQuotaSource({
        policy: data.refreshPolicy,
        target: accountId,
      }));
      if ("conflict" in result) return jsonError(409, "Reset key is assigned to another account.");
      return jsonOk(result);
    } catch {
      return jsonError(503, "Сервер дашборда не подтвердил результат. Повторите тот же запрос сброса.");
    }
  });
}
