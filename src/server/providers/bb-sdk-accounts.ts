import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { accountPoller, type QuotaSnapshot } from "./account-poller";
import { matchesConnection, nonEmpty, resolveHostIdentity, type BbSdkProviderProfile, type UsageOk } from "./bb-sdk-identity";
import { mapSdkWindows } from "./bb-sdk-windows";

export type { BbSdkProviderProfile };

function toQuotaSnapshot(usage: UsageOk, defaultGroupName: string): QuotaSnapshot {
  return {
    plan: nonEmpty(usage.planLabel),
    limits: mapSdkWindows(usage.windows, defaultGroupName),
  };
}

export function bbSdkProviderAccounts(bb: BbPluginApi, profile: BbSdkProviderProfile) {
  return accountPoller(bb, {
    storageKey: `provider-accounts:${profile.id}`,
    displayName: profile.displayName,
    quotaError: profile.quotaError,
    hideWhenEmpty: true,
    noSubsBeforeDiscovery: true,
    async probeHost(hostId, signal) {
      const resolved = await resolveHostIdentity(bb, profile, hostId, signal);
      if (resolved.status !== "signed-in") return { status: resolved.status };
      return {
        status: "signed-in",
        accountId: resolved.accountId,
        label: resolved.email,
        identityKind: resolved.identityKind,
        keySource: resolved.keySource,
        plan: resolved.plan,
        cachedQuota: resolved.cachedUsage ? toQuotaSnapshot(resolved.cachedUsage, profile.defaultGroupName) : undefined,
      };
    },
    async readQuota({ hostId, accountId, keySource, forceRefresh, cachedQuota, signal }) {
      if (!forceRefresh && cachedQuota) return cachedQuota;
      const response = await bb.sdk.system.usageLimits({
        hostId,
        providerId: profile.bbProviderId,
        refresh: forceRefresh,
        signal,
      }).catch(() => undefined);
      const raw = response?.[profile.bbProviderId];
      if (raw?.status !== "ok") return undefined;
      const usage = raw as UsageOk;
      if (!matchesConnection(usage, keySource, accountId)) return undefined;
      return toQuotaSnapshot(usage, profile.defaultGroupName);
    },
  });
}
