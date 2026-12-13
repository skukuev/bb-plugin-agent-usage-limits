import { type CSSProperties, useEffect, useRef, useState } from "react";
import { buttonClass, message, request, type Provider } from "../limits-client";
import { defaultProviderOrder, orderedProviders, type DirectoryProvider, type ProviderOrder } from "../provider-directory";
import { useFaviconColor } from "./favicon-color";
import { dashboardText, defaultDashboardLanguage, localizeProviderText, resolveDashboardLanguage } from "./language";
import { ProviderCard } from "./provider-card";

function refreshKey(providerId: string, accountId?: string) {
  return accountId ? `${providerId}:${accountId}` : providerId;
}

export function Dashboard({ directory, openSettings }: {
  directory: readonly DirectoryProvider[];
  openSettings: () => void;
}) {
  const faviconColor = useFaviconColor();
  const [language, setLanguage] = useState(defaultDashboardLanguage);
  const t = dashboardText(language);
  const [providerOrder, setProviderOrder] = useState(defaultProviderOrder);
  const [providers, setProviders] = useState<Provider[]>();
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  const refreshProvider = useRef<(id: string, accountId?: string) => void>(() => {});

  useEffect(() => {
    const lifetime = new AbortController();
    const attempts = new Map<string, { id: string; controller: AbortController }>();
    const lastResponse = new Map<string, number>();
    let sequence = 0;
    const retries = new Map<string, number>();
    let visibility = new Map<string, boolean>();
    let listing = false;

    function clearRetry(id: string) {
      window.clearTimeout(retries.get(id));
      retries.delete(id);
    }

    function refreshing(id: string) {
      return [...attempts.values()].some((attempt) => attempt.id === id);
    }

    function scheduleRetry(provider: Provider) {
      clearRetry(provider.id);
      if (!provider.enabled || provider.retryInMs == null || refreshing(provider.id)) return;
      const timer = window.setTimeout(() => {
        retries.delete(provider.id);
        if (!document.hidden) void refresh(provider.id, "retry");
      }, Math.min(provider.retryInMs, 2_147_483_647));
      retries.set(provider.id, timer);
    }

    async function refresh(id: string, mode?: "automatic" | "retry", accountId?: string) {
      const key = refreshKey(id, accountId);
      if (attempts.has(key) || visibility.get(id) !== true) return;
      const order = ++sequence;
      clearRetry(id);
      const attempt = new AbortController();
      const entry = { id, controller: attempt };
      attempts.set(key, entry);
      setPending(new Set(attempts.keys()));
      let updated: Provider | undefined;
      try {
        const suffix = mode ? `?mode=${mode}` : accountId ? `?account=${encodeURIComponent(accountId)}` : "";
        updated = await request<Provider>(`limits/${encodeURIComponent(id)}${suffix}`, { signal: attempt.signal });
        const result = updated;
        if (!attempt.signal.aborted && order >= (lastResponse.get(id) ?? 0)) {
          lastResponse.set(id, order);
          setProviders((current) => current?.map((provider) => provider.id === id ? result : provider));
        }
      } catch (error) {
        if (!attempt.signal.aborted && order >= (lastResponse.get(id) ?? 0)) {
          lastResponse.set(id, order);
          setProviders((current) => current?.map((provider) => provider.id === id
            ? { ...provider, error: message(error) } : provider));
        }
      } finally {
        if (attempts.get(key) === entry) attempts.delete(key);
        if (!lifetime.signal.aborted) {
          if (updated && !attempt.signal.aborted && order === lastResponse.get(id)) scheduleRetry(updated);
          setPending(new Set(attempts.keys()));
        }
      }
    }

    async function list() {
      if (listing) return;
      listing = true;
      try {
        const { providers, dashboardLanguage, providerOrder } = await request<{ providers: Provider[]; dashboardLanguage?: unknown; providerOrder?: ProviderOrder }>("providers", { signal: lifetime.signal });
        if (lifetime.signal.aborted) return;
        setProviderOrder(providerOrder ?? defaultProviderOrder);
        setLanguage(resolveDashboardLanguage(dashboardLanguage));
        const changed = providers.filter((provider) => provider.enabled && !visibility.get(provider.id));
        const previousVisibility = visibility;
        visibility = new Map(providers.map((provider) => [provider.id, provider.enabled]));
        for (const [key, { id, controller }] of attempts) {
          if (!visibility.get(id)) {
            controller.abort();
            attempts.delete(key);
          }
        }
        setProviders((current) => providers.map((provider) => {
          const previous = current?.find(({ id }) => id === provider.id);
          return previous && previous.enabled === provider.enabled && refreshing(provider.id) ? previous : provider;
        }));
        setError("");
        for (const provider of providers) scheduleRetry(provider);
        for (const provider of changed) {
          if (previousVisibility.has(provider.id)) void refresh(provider.id);
          else if (provider.automaticRefreshDue) void refresh(provider.id, "automatic");
        }
      } catch (error) {
        if (!lifetime.signal.aborted) setError(message(error));
      } finally {
        listing = false;
      }
    }

    refreshProvider.current = (id, accountId) => { void refresh(id, undefined, accountId); };
    void list();
    const timer = window.setInterval(() => { if (!document.hidden) void list(); }, 3000);
    return () => {
      window.clearInterval(timer);
      lifetime.abort();
      attempts.forEach(({ controller }) => controller.abort());
      retries.forEach((timer) => window.clearTimeout(timer));
    };
  }, []);

  const enabled = providers && orderedProviders(providers.filter((provider) => provider.enabled), directory, providerOrder);
  return (
    <div className="h-full overflow-auto bg-background text-foreground"
      style={{ "--usage-limit-fill": faviconColor } as CSSProperties}>
      <main lang={language} className="mx-auto max-w-3xl space-y-3 p-3">
        <h1 className="text-lg font-semibold">{t("heading")}</h1>
        {error && <p role="alert" className="text-sm text-destructive">{localizeProviderText(error, language)}</p>}
        {!providers && !error && <p role="status" className="text-sm text-muted-foreground">{t("loading")}</p>}
        {enabled?.length === 0 && (
          <div className="space-y-2 text-sm">
            <p>{t("allDisabled")}</p>
            <button type="button" className={buttonClass} onClick={openSettings}>{t("openSettings")}</button>
          </div>
        )}
        {enabled?.map(({ provider, icon }) => {
          const inactive = new Map(provider.machineIssues?.filter(({ status }) => status === "cli-missing")
            .map(({ id, name }) => [id, { id, name, status: "inactive" as const }]));
          const assigned = new Set(provider.accounts?.flatMap(({ machines }) => machines.map(({ id }) => id)));
          const unassigned = [...inactive.values()].filter(({ id }) => !assigned.has(id));
          const machineIssues = provider.machineIssues?.filter(({ status }) => status !== "cli-missing");
          return (
            <div key={provider.id} className="space-y-3">
              {provider.accounts?.length ? provider.accounts.map((account, index) => (
                <ProviderCard key={account.accountId} language={language} icon={icon}
                  provider={{ ...provider, ...account, machineIssues: index === 0 ? machineIssues : undefined }}
                  machines={[
                    ...account.machines.map((machine) => inactive.get(machine.id) ?? machine),
                    ...(index === 0 ? unassigned : []),
                  ]}
                  pending={pending.has(provider.id) || pending.has(refreshKey(provider.id, account.accountId))}
                  refresh={() => refreshProvider.current(provider.id, account.accountId)} />
              )) : (
                <ProviderCard provider={{ ...provider, machineIssues }} language={language} icon={icon}
                  machines={unassigned.length ? unassigned : undefined} pending={pending.has(provider.id)}
                  refresh={() => refreshProvider.current(provider.id)} />
              )}
            </div>
          );
        })}
      </main>
    </div>
  );
}
