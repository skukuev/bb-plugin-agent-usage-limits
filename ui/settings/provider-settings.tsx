import { useEffect, useState } from "react";
import { message, request, type Provider, type RefreshPolicy, type SubscriptionsConfig } from "../limits-client";

import { resolveDashboardLanguage } from "../dashboard/language";
import { defaultProviderOrder, mergeDirectory, orderedProviders, type DirectoryProvider, type ProviderOrder } from "../provider-directory";
import { DashboardLanguageSetting } from "./dashboard-language";
import { fieldLabelClass, fieldRowClass } from "./field-style";
import { ProviderRows } from "./provider-rows";
import { RefreshInterval } from "./refresh-interval";
import { SubscriptionsSection } from "./subscriptions-section";

type RefreshIntervals = {
  refreshDefaults: RefreshPolicy;
  dashboardLanguage?: unknown;
  refreshOverrides: Record<keyof RefreshPolicy, number | null>;
};

export function ProviderSettings({ directory }: { directory: readonly DirectoryProvider[] }) {
  const [providers, setProviders] = useState<Provider[]>();
  const [catalog, setCatalog] = useState<DirectoryProvider[]>();
  const [order, setOrder] = useState(defaultProviderOrder);
  const [pending, setPending] = useState(false);
  const [intervals, setIntervals] = useState<RefreshIntervals>();
  const [subscriptions, setSubscriptions] = useState<SubscriptionsConfig>();
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    request<{ providers: Provider[]; catalog?: DirectoryProvider[]; providerOrder?: ProviderOrder; subscriptions?: SubscriptionsConfig } & RefreshIntervals>("providers", { signal: controller.signal })
      .then(({ providers, catalog, refreshDefaults, refreshOverrides, dashboardLanguage, providerOrder, subscriptions }) => {
        setOrder(providerOrder ?? defaultProviderOrder);
        setCatalog(catalog);
        setProviders(providers);
        setIntervals({ refreshDefaults, refreshOverrides, dashboardLanguage });
        if (subscriptions) setSubscriptions(subscriptions);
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

  async function saveOrder(next: ProviderOrder) {
    setPending(true);
    setError("");
    setOrder(next);
    try {
      await request<ProviderOrder>("provider-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      });
    } catch (error) {
      setOrder(order);
      setError(message(error));
    } finally {
      setPending(false);
    }
  }

  const fullDirectory = mergeDirectory(directory, catalog);

  function syncOrder(sync: boolean) {
    if (!providers) return;
    const source = order.ids.length ? { ...order, sync: false } : order;
    const ids = orderedProviders(providers, fullDirectory, source).map(({ provider }) => provider.id);
    void saveOrder({ sync, ids });
  }

  const cards = providers && orderedProviders(providers, fullDirectory, order);

  return (
    <>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!providers && !error && <p role="status" className="text-sm text-muted-foreground">Loading settings</p>}
      {intervals && cards && (
        <div className="space-y-4 rounded-lg border border-border bg-card p-3 text-sm text-card-foreground">
          <section aria-labelledby="dashboard-settings-heading" className="space-y-3">
            <h3 id="dashboard-settings-heading" className="text-sm font-semibold">Dashboard</h3>
            <DashboardLanguageSetting initial={resolveDashboardLanguage(intervals.dashboardLanguage)} />
            <RefreshInterval field="freshnessSeconds" label="Snapshot freshness (s)"
              hint="0: Refresh on open"
              initial={intervals.refreshOverrides.freshnessSeconds}
              fallback={intervals.refreshDefaults.freshnessSeconds} />
            <RefreshInterval field="retrySeconds" label="Retry on failure (s)"
              hint="0: Off"
              initial={intervals.refreshOverrides.retrySeconds}
              fallback={intervals.refreshDefaults.retrySeconds} />
          </section>
          <section aria-labelledby="provider-order-heading" className="space-y-3">
            <h3 id="provider-order-heading" className="text-sm font-semibold">Order</h3>
            <div className={fieldRowClass}>
              <div className="min-w-0 whitespace-normal">
                <label htmlFor="sync-provider-order" className={fieldLabelClass}>
                  Sync provider order
                </label>
                <p id="sync-provider-order-hint" className="text-muted-foreground">
                  {order.sync ? "Follow the order in Settings → Providers." : "Drag to reorder dashboard providers."}
                </p>
              </div>
              <input id="sync-provider-order" type="checkbox" className="size-4 shrink-0 accent-foreground"
                aria-describedby="sync-provider-order-hint" checked={order.sync} disabled={pending}
                onChange={(event) => syncOrder(event.currentTarget.checked)} />
            </div>
            <ProviderRows rows={cards} sync={order.sync} pending={pending}
              move={(ids) => void saveOrder({ sync: false, ids })} toggle={(id, enabled) => void toggle(id, enabled)} />
          </section>
        </div>
      )}
      {cards && subscriptions && <SubscriptionsSection initial={subscriptions} providers={cards} />}
    </>
  );
}
