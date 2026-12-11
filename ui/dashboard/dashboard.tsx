import { useEffect, useRef, useState } from "react";
import { buttonClass, message, request, type Provider, type RefreshPolicy } from "../limits-client";
import { orderedProviders, type DirectoryProvider } from "../provider-directory";
import { ProviderCard } from "./provider-card";

export function Dashboard({ directory, openSettings }: {
  directory: readonly DirectoryProvider[];
  openSettings: () => void;
}) {
  const [providers, setProviders] = useState<Provider[]>();
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  const refreshProvider = useRef<(id: string) => void>(() => {});

  useEffect(() => {
    const lifetime = new AbortController();
    const attempts = new Map<string, AbortController>();
    const retries = new Map<string, number>();
    let visibility = new Map<string, boolean>();
    let listing = false;

    function clearRetry(id: string) {
      window.clearTimeout(retries.get(id));
      retries.delete(id);
    }

    function scheduleRetry(provider: Provider) {
      clearRetry(provider.id);
      if (!provider.enabled || provider.retryInMs == null || attempts.has(provider.id)) return;
      const timer = window.setTimeout(() => {
        retries.delete(provider.id);
        if (!document.hidden) void refresh(provider.id, "retry");
      }, Math.min(provider.retryInMs, 2_147_483_647));
      retries.set(provider.id, timer);
    }

    async function refresh(id: string, mode?: "automatic" | "periodic" | "retry") {
      if (attempts.has(id) || visibility.get(id) !== true) return;
      clearRetry(id);
      const attempt = new AbortController();
      attempts.set(id, attempt);
      setPending(new Set(attempts.keys()));
      let updated: Provider | undefined;
      try {
        const suffix = mode ? `?mode=${mode}` : "";
        updated = await request<Provider>(`limits/${encodeURIComponent(id)}${suffix}`, { signal: attempt.signal });
        const result = updated;
        if (!attempt.signal.aborted) {
          setProviders((current) => current?.map((provider) => provider.id === id ? result : provider));
        }
      } catch (error) {
        if (!attempt.signal.aborted) {
          setProviders((current) => current?.map((provider) => provider.id === id
            ? { ...provider, error: message(error) } : provider));
        }
      } finally {
        if (attempts.get(id) === attempt) attempts.delete(id);
        if (!lifetime.signal.aborted) {
          if (updated && !attempt.signal.aborted) scheduleRetry(updated);
          setPending(new Set(attempts.keys()));
        }
      }
    }

    async function list() {
      if (listing) return;
      listing = true;
      try {
        const { providers, refreshPolicy } = await request<{ providers: Provider[]; refreshPolicy: RefreshPolicy }>(
          "providers", { signal: lifetime.signal },
        );
        if (lifetime.signal.aborted) return;
        const previousVisibility = visibility;
        visibility = new Map(providers.map((provider) => [provider.id, provider.enabled]));
        for (const [id, attempt] of attempts) {
          if (!visibility.get(id)) {
            attempt.abort();
            attempts.delete(id);
          }
        }
        setProviders((current) => providers.map((provider) => {
          const previous = current?.find(({ id }) => id === provider.id);
          return previous && previous.enabled === provider.enabled && attempts.has(provider.id) ? previous : provider;
        }));
        setError("");
        for (const provider of providers) {
          scheduleRetry(provider);
          if (!provider.enabled) continue;
          const wasEnabled = previousVisibility.get(provider.id);
          if (wasEnabled === false) {
            void refresh(provider.id);
          } else if (provider.automaticRefreshDue) {
            if (wasEnabled === undefined) void refresh(provider.id, "automatic");
            else if (!document.hidden && refreshPolicy.freshnessSeconds > 0 && !provider.error) {
              void refresh(provider.id, "periodic");
            }
          }
        }
      } catch (error) {
        if (!lifetime.signal.aborted) setError(message(error));
      } finally {
        listing = false;
      }
    }

    refreshProvider.current = refresh;
    void list();
    const timer = window.setInterval(() => { if (!document.hidden) void list(); }, 3000);
    return () => {
      window.clearInterval(timer);
      lifetime.abort();
      attempts.forEach((attempt) => attempt.abort());
      retries.forEach((timer) => window.clearTimeout(timer));
    };
  }, []);

  const enabled = providers && orderedProviders(providers.filter((provider) => provider.enabled), directory);
  return (
    <div className="h-full overflow-auto bg-background text-foreground">
      <main className="mx-auto max-w-3xl space-y-3 p-3">
        <h1 className="text-lg font-semibold">Лимиты провайдеров</h1>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {!providers && !error && <p role="status" className="text-sm text-muted-foreground">Загрузка провайдеров</p>}
        {enabled?.length === 0 && (
          <div className="space-y-2 text-sm">
            <p>Все провайдеры выключены.</p>
            <button type="button" className={buttonClass} onClick={openSettings}>Открыть настройки</button>
          </div>
        )}
        {enabled?.map(({ provider, icon }) => (
          <ProviderCard key={provider.id} provider={provider} icon={icon} pending={pending.has(provider.id)}
            refresh={() => refreshProvider.current(provider.id)} />
        ))}
      </main>
    </div>
  );
}
