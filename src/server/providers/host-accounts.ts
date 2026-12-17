import { createHash } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { HostProviderId, ProviderHostClient } from "../../shared/host-contract";
import { providerName } from "../../shared/providers";
import { accountPoller } from "./account-poller";

const quotaErrors: Record<HostProviderId, string> = {
  agy: "Antigravity CLI не вернул квоты. Проверьте вход через Google Account и agy usage --json.",
  codex: "Codex не вернул результат.",
  kimi: "Локальный сервер Kimi Code не вернул данные.",
};

function emailAccountId(email: string) {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

export function providerAccounts(
  bb: BbPluginApi,
  client: ProviderHostClient,
  id: HostProviderId,
) {
  return accountPoller(bb, {
    storageKey: id === "agy" ? "antigravity-accounts" : `provider-accounts:${id}`,
    displayName: providerName(id),
    quotaError: quotaErrors[id],
    async probeHost(hostId, signal) {
      const profile = await client.call("profile", { provider: id }, { hostId, signal, timeoutMs: 28000 }).catch(() => undefined);
      if (profile?.status === "signed-in") {
        return {
          status: "signed-in",
          accountId: emailAccountId(profile.email),
          label: profile.email,
          identityKind: "email",
          keySource: "email",
        };
      }
      return { status: profile?.status ?? "profile-unavailable" };
    },
    async readQuota({ hostId, label, signal }) {
      const quota = await client.call("quota", { provider: id, email: label }, { hostId, signal, timeoutMs: 50000 }).catch(() => undefined);
      if (quota?.status !== "ok") return undefined;
      return {
        plan: quota.plan,
        region: quota.region,
        limits: quota.limits,
        resets: quota.resets,
      };
    },
  });
}
