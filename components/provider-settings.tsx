import { useEffect, useState } from "react";
import { message, request, type Provider } from "../lib/provider-limits";

export function ProviderSettings() {
  const [providers, setProviders] = useState<Provider[]>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    request<{ providers: Provider[] }>("providers", { signal: controller.signal })
      .then(({ providers }) => setProviders(providers))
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

  return (
    <>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {!providers && !error && <p role="status" className="text-sm text-muted-foreground">Загрузка настроек</p>}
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
