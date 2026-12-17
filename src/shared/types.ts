export type BillingCycle = "one-time" | "monthly" | "yearly";

export type LimitWindow = {
  durationMins?: number;
  label?: string;
  remainingPercent?: number;
  usedPercent?: number;
  remainingCount?: number;
  resetsAt?: number | string | null;
  codeUsedPercent?: number;
};

export type LimitGroup = {
  name: string;
  windows: LimitWindow[];
};

export type RefreshPolicy = {
  freshnessSeconds: number;
  retrySeconds: number;
};

export type ProviderOrder = {
  sync: boolean;
  ids: string[];
};

export type MachineIssue = {
  id: string;
  name: string;
  status: "profile-unavailable" | "email-unavailable" | "session-expired" | "signed-out" | "offline";
};

export type Machine = {
  id: string;
  name: string;
  status: "active" | "unverified" | "error" | MachineIssue["status"];
  confirmedAt?: string;
};

export function isMachineIssueError(status?: Machine["status"] | "cli-missing") {
  return status === "error" || status === "profile-unavailable" || status === "email-unavailable" || status === "session-expired";
}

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
  limits?: LimitGroup[];
  accountError?: string;
  error?: string;
  updatedAt?: string;
  subscription?: AccountSubscription;
  resets?: { availableCount: number; credits: { expiresAt?: number | string | null }[] };
};
