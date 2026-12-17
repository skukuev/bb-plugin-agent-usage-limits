import { createHash } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { SdkUsageWindow } from "./bb-sdk-windows";

export type BbSdkProviderProfile = {
  id: string;
  bbProviderId: string;
  displayName: string;
  defaultGroupName: string;
  quotaError: string;
  quietUnauthenticated?: boolean;
};

export type UsageOk = {
  status: "ok";
  accountEmail: string | null;
  planLabel: string | null;
  windows: SdkUsageWindow[];
  accountKey?: unknown;
};

export type KeySource = "email" | "key" | "host";

export type ResolvedIdentity =
  | {
    status: "signed-in";
    accountId: string;
    email?: string;
    identityKind: "email" | "account";
    keySource: KeySource;
    plan?: string;
    cachedUsage?: UsageOk;
  }
  | { status: "cli-missing" | "signed-out" | "session-expired" | "profile-unavailable" };

export function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function hashIdentity(prefix: KeySource, raw: string) {
  const normalized = prefix === "email" ? raw.trim().toLowerCase() : `${prefix}:${raw.trim().toLowerCase()}`;
  return createHash("sha256").update(normalized).digest("hex");
}

export function assignLabel(
  state: { accountNumbers?: Record<string, number>; nextAccountNumber?: number },
  accountId: string,
  displayName: string,
): string {
  state.accountNumbers ??= {};
  let num = state.accountNumbers[accountId];
  if (num === undefined) {
    num = state.nextAccountNumber ?? 1;
    state.accountNumbers[accountId] = num;
    state.nextAccountNumber = num + 1;
  }
  return `${displayName} #${num}`;
}

export function usageIdentity(usage: UsageOk, hostId: string): {
  accountId: string;
  email?: string;
  identityKind: "email" | "account";
  keySource: KeySource;
} {
  const email = nonEmpty(usage.accountEmail);
  if (email) return { accountId: hashIdentity("email", email), email, identityKind: "email", keySource: "email" };
  const key = nonEmpty(usage.accountKey);
  if (key) return { accountId: hashIdentity("key", key), identityKind: "account", keySource: "key" };
  return { accountId: hashIdentity("host", hostId), identityKind: "account", keySource: "host" };
}

export function matchesConnection(usage: UsageOk, keySource: KeySource | undefined, expectedAccountId: string): boolean {
  const email = nonEmpty(usage.accountEmail);
  if (email && keySource === "email") return hashIdentity("email", email) === expectedAccountId;
  const key = nonEmpty(usage.accountKey);
  if (key && keySource === "key") return hashIdentity("key", key) === expectedAccountId;
  return true;
}

export async function resolveHostIdentity(
  bb: BbPluginApi,
  profile: BbSdkProviderProfile,
  hostId: string,
  signal: AbortSignal,
): Promise<ResolvedIdentity> {
  const states = await bb.sdk.system.providerStates({
    hostId,
    providerId: profile.bbProviderId,
    capability: "usage",
    signal,
  }).catch(() => undefined);
  if (!states) return { status: "profile-unavailable" };
  const entry = states.providers.find((item) => item.providerId === profile.bbProviderId);
  if (!entry || entry.status === "not_installed") return { status: "cli-missing" };
  if (entry.status === "unauthenticated") return { status: profile.quietUnauthenticated ? "cli-missing" : "signed-out" };
  if (entry.status === "expired") return { status: "session-expired" };
  if (entry.status !== "ready") return { status: "profile-unavailable" };

  const email = nonEmpty(entry.accountEmail);
  const statePlan = nonEmpty(entry.planLabel);
  if (email) {
    return { status: "signed-in", accountId: hashIdentity("email", email), email, identityKind: "email", keySource: "email", plan: statePlan };
  }
  const cached = await bb.sdk.system.usageLimits({
    hostId,
    providerId: profile.bbProviderId,
    refresh: false,
    signal,
  }).catch(() => undefined);
  const usage = cached?.[profile.bbProviderId];
  if (!usage || usage.status === "not_installed") return { status: "cli-missing" };
  if (usage.status === "unauthenticated") return { status: profile.quietUnauthenticated ? "cli-missing" : "signed-out" };
  if (usage.status === "expired") return { status: "session-expired" };
  if (usage.status === "error") {
    const errorEmail = nonEmpty(usage.accountEmail);
    const errorKey = nonEmpty((usage as Record<string, unknown>).accountKey);
    if (errorEmail) return { status: "signed-in", accountId: hashIdentity("email", errorEmail), email: errorEmail, identityKind: "email", keySource: "email", plan: nonEmpty(usage.planLabel) ?? statePlan };
    if (errorKey) return { status: "signed-in", accountId: hashIdentity("key", errorKey), identityKind: "account", keySource: "key", plan: nonEmpty(usage.planLabel) ?? statePlan };
    return { status: "profile-unavailable" };
  }
  return {
    status: "signed-in",
    ...usageIdentity(usage as UsageOk, hostId),
    plan: nonEmpty(usage.planLabel) ?? statePlan,
    cachedUsage: usage as UsageOk,
  };
}
