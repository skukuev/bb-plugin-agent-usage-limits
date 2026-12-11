import { useEffect, useRef, useState } from "react";
import { buttonClass, message, request, type Provider } from "../lib/provider-limits";
import { ProviderCard } from "./provider-card";

export function Dashboard({ openSettings }: { openSettings: () => void }) {
  const [providers, setProviders] = useState<Provider[]>();
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  const commands = useRef({ refresh: (_id?: string) => {} });

  useEffect(() => {
    const lifetime = new AbortController();
    const attempts = new Map<string, AbortController>();
    let visibility = new Map<string, boolean>();
    let listing = false;

    async function refresh(id: string) {
      if (attempts.has(id) || visibility.get(id) !== true) return;
      const attempt = new AbortController();
      attempts.set(id, attempt);
      setPending(new Set(attempts.keys()));
      try {
        const updated = await request<Provider>(`limits/${encodeURIComponent(id)}`, { signal: attempt.signal });
        if (!attempt.signal.aborted) {
          setProviders((current) => current?.map((provider) => provider.id === id ? updated : provider));
        }
      } catch (error) {
        if (!attempt.signal.aborted) {
          setProviders((current) => current?.map((provider) => provider.id === id
            ? { ...provider, error: message(error) } : provider));
        }
      } finally {
        if (attempts.get(id) === attempt) attempts.delete(id);
        if (!lifetime.signal.aborted) setPending(new Set(attempts.keys()));
      }
    }

    async function list(refreshAll = false) {
      if (listing) return;
      listing = true;
      try {
        const { providers } = await request<{ providers: Provider[] }>("providers", { signal: lifetime.signal });
        if (lifetime.signal.aborted) return;
        const changed = providers.filter((provider) => provider.enabled && !visibility.get(provider.id));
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
        for (const provider of refreshAll ? providers : changed) void refresh(provider.id);
      } catch (error) {
        if (!lifetime.signal.aborted) setError(message(error));
      } finally {
        listing = false;
      }
    }

    commands.current = { refresh: (id) => { if (id) void refresh(id); else void list(true); } };
    void list(true);
    const timer = window.setInterval(() => { if (!document.hidden) void list(); }, 3000);
    return () => {
      window.clearInterval(timer);
      lifetime.abort();
      attempts.forEach((attempt) => attempt.abort());
    };
  }, []);

  const enabled = providers?.filter((provider) => provider.enabled);
  return (
    <div className="h-full overflow-auto bg-background text-foreground">
      <main className="mx-auto max-w-3xl space-y-3 p-3">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-lg font-semibold">Лимиты провайдеров</h1>
          <button type="button" className={buttonClass} onClick={() => commands.current.refresh()}>Обновить</button>
        </header>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {!providers && !error && <p role="status" className="text-sm text-muted-foreground">Загрузка провайдеров</p>}
        {enabled?.length === 0 && (
          <div className="space-y-2 text-sm">
            <p>Все провайдеры выключены.</p>
            <button type="button" className={buttonClass} onClick={openSettings}>Открыть настройки</button>
          </div>
        )}
        {enabled?.map((provider) => (
          <ProviderCard key={provider.id} provider={provider} pending={pending.has(provider.id)}
            refresh={() => commands.current.refresh(provider.id)} />
        ))}
      </main>
    </div>
  );
}
