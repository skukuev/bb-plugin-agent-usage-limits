import type { BillingCycle } from "../bb-integration/subscription-dates";

export type LimitWindow = {
  durationMins?: number;
  label?: string;
  remainingPercent?: number;
  usedPercent?: number;
  remainingCount?: number;
  resetsAt?: number | string | null;
  codeUsedPercent?: number;
};

export type RefreshPolicy = {
  freshnessSeconds: number;
  retrySeconds: number;
};

export type Machine = {
  id: string;
  name: string;
  status: "active" | "unverified" | "error" | MachineIssue["status"];
  confirmedAt?: string;
};

export type { BillingCycle };

export type AccountSubscription = {
  cycle: BillingCycle;
  activeUntil: string;
  remainingDays?: number;
};

export type SubscriptionAccountRow = {
  providerId: string;
  accountId: string;
  email: string;
  cycle?: BillingCycle;
  activeUntil?: string;
};

export type SubscriptionsConfig = {
  remindDaysBefore: number;
  reminderTime: string;
  usesDefaultRemindDaysBefore?: boolean;
  usesDefaultReminderTime?: boolean;
  serverTimeZone: string;
  accounts: SubscriptionAccountRow[];
};

export type AccountCard = Pick<Provider, "accountError" | "error" | "limits" | "resets" | "updatedAt"> & {
  accountId: string;
  account: { email: string; identityKind?: "email" | "account"; plan?: string; region?: string };
  machines: Machine[];
  subscription?: AccountSubscription;
};

export type MachineIssue = {
  id: string;
  name: string;
  status: "profile-unavailable" | "email-unavailable" | "session-expired" | "signed-out" | "offline";
};

export function isMachineIssueError(status?: Machine["status"] | "cli-missing") {
  return status === "error" || status === "profile-unavailable" || status === "email-unavailable" || status === "session-expired";
}

export type Provider = {
  id: string;
  accountId?: string;
  name: string;
  enabled: boolean;
  hideWhenEmpty?: boolean;
  noSubs?: boolean;
  accounts?: AccountCard[];
  machineIssues?: MachineIssue[];
  automaticRefreshDue?: boolean;
  retryInMs?: number;
  account?: { email?: string; identityKind?: "email" | "account"; plan?: string; region?: string };
  limits?: { name: string; windows: LimitWindow[] }[];
  accountError?: string;
  error?: string;
  updatedAt?: string;
  subscription?: AccountSubscription;
  resets?: { availableCount: number; credits: { expiresAt?: number | string | null }[] };
};

export async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`/api/v1/plugins/agent-usage-limits/http/api/${path}`, {
    cache: "no-store",
    ...options,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Data is unavailable.");
  return result as T;
}

export function message(error: unknown) {
  return error instanceof Error ? error.message : "Data is unavailable.";
}

export const buttonClass =
  "rounded-md border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted disabled:opacity-50";
