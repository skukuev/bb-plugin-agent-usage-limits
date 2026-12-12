import { experimental_ProviderIcon as ProviderIcon } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import { message, request, type DashboardLanguage, type Provider, type RefreshPolicy } from "../limits-client";

import { orderedProviders, type DirectoryProvider } from "../provider-directory";
import { DashboardLanguageSetting } from "./dashboard-language";
import { RefreshInterval } from "./refresh-interval";

type RefreshIntervals = {
  refreshDefaults: RefreshPolicy;
  dashboardLanguage?: DashboardLanguage;
  refreshOverrides: Record<keyof RefreshPolicy, number | null>;
};

export function ProviderSettings({ directory }: { directory: readonly DirectoryProvider[] }) {
  const [providers, setProviders] = useState<Provider[]>();
  const [pending, setPending] = useState(false);
  const [intervals, setIntervals] = useState<RefreshIntervals>();
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    request<{ providers: Provider[] } & RefreshIntervals>("providers", { signal: controller.signal })
      .then(({ providers, refreshDefaults, refreshOverrides, dashboardLanguage }) => {
        setProviders(providers);
        setIntervals({ refreshDefaults, refreshOverrides, dashboardLanguage });
      })
      .catch((error: unknown) => { if (!controller.signal.aborted) setError(message(error)); });
    return () => controller.abort();
  }, []);

  async function toggle(id: string, enabled: boolean) {
    setPending(true);
    setError("");
    try {
      const result = await request<{ providers: Record<string, boolean> }>("providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, enabled }),
      });
      setProviders((current) => current?.map((provider) => ({
        ...provider, enabled: result.providers[provider.id],
      })));
    } catch (error) {
      setError(message(error));
    } finally {
      setPending(false);
    }
  }

  const cards = providers && orderedProviders(providers, directory);

  return (
    <>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!providers && !error && <p role="status" className="text-sm text-muted-foreground">Loading settings</p>}
      {intervals && (
        <div className="mb-3 space-y-3 rounded-lg border border-border bg-card p-3 text-sm text-card-foreground">
          <DashboardLanguageSetting initial={intervals.dashboardLanguage ?? "ru"} />
          <RefreshInterval field="freshnessSeconds" label="Snapshot freshness (seconds)"
            hint="Use 0 to refresh each time the dashboard opens."
            initial={intervals.refreshOverrides.freshnessSeconds}
            fallback={intervals.refreshDefaults.freshnessSeconds} />
          <RefreshInterval field="retrySeconds" label="Retry after an error (seconds)"
            hint="Use 0 to disable automatic retries."
            initial={intervals.refreshOverrides.retrySeconds}
            fallback={intervals.refreshDefaults.retrySeconds} />
        </div>
      )}
      {cards && (
        <ul className="space-y-2">
          {cards.map(({ provider, icon, name }) => (
            <li key={provider.id}>
              <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-border bg-card p-3 text-card-foreground hover:bg-muted/40">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted">
                  <ProviderIcon providerKind="agent" provider={icon} className="size-5" aria-hidden />
                </span>
                <span className="min-w-0 flex-1 break-words text-sm font-medium">{name}</span>
                <span className="relative inline-flex shrink-0">
                  <input
                    type="checkbox" role="switch" className="peer sr-only" checked={provider.enabled} disabled={pending}
                    onChange={(event) => void toggle(provider.id, event.currentTarget.checked)}
                  />
                  <span aria-hidden="true" className="flex h-5 w-9 items-center rounded-full bg-input p-0.5 motion-safe:transition-colors peer-checked:bg-primary peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring peer-disabled:opacity-50 peer-checked:[&>span]:translate-x-4">
                    <span className="size-4 rounded-full bg-background motion-safe:transition-transform" />
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
