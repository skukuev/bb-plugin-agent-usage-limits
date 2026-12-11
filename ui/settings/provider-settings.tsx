import { experimental_ProviderIcon as ProviderIcon } from "@get-bb/plugin-sdk/app";
import { useEffect, useState, type ComponentProps, type FormEvent } from "react";
import { buttonClass, message, request, type Provider, type RefreshPolicy } from "../limits-client";

type DirectoryProvider = ComponentProps<typeof ProviderIcon>["provider"] & { displayName: string };

const directoryIds: Record<string, string> = {
  codex: "codex",
  kimi: "acp-kimi-code",
  agy: "acp-antigravity",
};

export function ProviderSettings({ directory }: { directory: readonly DirectoryProvider[] }) {
  const [providers, setProviders] = useState<Provider[]>();
  const [pending, setPending] = useState(false);
  const [intervals, setIntervals] = useState<{ freshnessSeconds: string; retrySeconds: string }>();
  const [savedPolicy, setSavedPolicy] = useState<RefreshPolicy>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    request<{ providers: Provider[]; refreshPolicy: RefreshPolicy }>("providers", { signal: controller.signal })
      .then(({ providers, refreshPolicy }) => {
        setProviders(providers);
        setSavedPolicy(refreshPolicy);
        setIntervals(asInputs(refreshPolicy));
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

  async function savePolicy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!intervals || saving) return;
    setSaving(true);
    setError("");
    try {
      const result = await request<{ refreshPolicy: RefreshPolicy }>("refresh-policy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          freshnessSeconds: Number(intervals.freshnessSeconds),
          retrySeconds: Number(intervals.retrySeconds),
        }),
      });
      setSavedPolicy(result.refreshPolicy);
      setIntervals(asInputs(result.refreshPolicy));
    } catch (error) {
      setError(message(error));
    } finally {
      setSaving(false);
    }
  }

  const dirty = intervals && savedPolicy && (
    intervals.freshnessSeconds !== String(savedPolicy.freshnessSeconds) ||
    intervals.retrySeconds !== String(savedPolicy.retrySeconds)
  );

  const directoryById = new Map(directory.map((entry, order) => [entry.id, { entry, order }]));
  const cards = providers?.map((provider) => {
    const id = directoryIds[provider.id] ?? provider.id;
    const match = directoryById.get(id);
    return {
      provider,
      icon: match?.entry ?? { id },
      name: match?.entry.displayName ?? provider.name,
      order: match?.order ?? Number.POSITIVE_INFINITY,
    };
  }).sort((left, right) => left.order - right.order);

  return (
    <>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!providers && !error && <p role="status" className="text-sm text-muted-foreground">Загрузка настроек</p>}
      {intervals && (
        <form className="mb-3 space-y-3 rounded-lg border border-border bg-card p-3 text-sm text-card-foreground" onSubmit={(event) => void savePolicy(event)}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="provider-limits-freshness">
              Свежесть снимка, с
              <span className="block text-muted-foreground">0 — обновлять при каждом открытии.</span>
            </label>
            <input id="provider-limits-freshness" className="w-24 rounded-md border border-border bg-background px-2 py-1"
              type="number" min={0} max={4_294_967_295} step={1} required disabled={saving}
              value={intervals.freshnessSeconds}
              onChange={(event) => setIntervals({ ...intervals, freshnessSeconds: event.currentTarget.value })} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="provider-limits-retry">
              Автоповтор после ошибки, с
              <span className="block text-muted-foreground">0 — отключить автоповтор.</span>
            </label>
            <input id="provider-limits-retry" className="w-24 rounded-md border border-border bg-background px-2 py-1"
              type="number" min={0} max={4_294_967_295} step={1} required disabled={saving}
              value={intervals.retrySeconds}
              onChange={(event) => setIntervals({ ...intervals, retrySeconds: event.currentTarget.value })} />
          </div>
          <button type="submit" className={buttonClass} disabled={!dirty || saving}>
            {saving ? "Сохранение" : "Сохранить интервалы"}
          </button>
        </form>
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


function asInputs(policy: RefreshPolicy) {
  return {
    freshnessSeconds: String(policy.freshnessSeconds),
    retrySeconds: String(policy.retrySeconds),
  };
}
