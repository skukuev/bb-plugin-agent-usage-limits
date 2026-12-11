import { useEffect, useState, type FormEvent } from "react";
import { buttonClass, message, request, type Provider, type RefreshPolicy } from "../limits-client";

export function ProviderSettings() {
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
      {providers && (
        <div className="divide-y divide-border rounded-lg border border-border bg-card text-card-foreground">
          {providers.map((provider) => (
            <label key={provider.id} className="flex items-center justify-between gap-3 p-3 text-sm">
              {provider.name}
              <input
                type="checkbox" role="switch" checked={provider.enabled} disabled={pending}
                onChange={(event) => void toggle(provider.id, event.currentTarget.checked)}
              />
            </label>
          ))}
        </div>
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
