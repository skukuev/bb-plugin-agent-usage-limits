export {
  isMachineIssueError,
  type AccountCard,
  type AccountSubscription,
  type BillingCycle,
  type LimitGroup,
  type LimitWindow,
  type Machine,
  type MachineIssue,
  type Provider,
  type ProviderOrder,
  type RefreshPolicy,
  type SubscriptionAccountRow,
  type SubscriptionsConfig,
} from "../shared/types";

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
