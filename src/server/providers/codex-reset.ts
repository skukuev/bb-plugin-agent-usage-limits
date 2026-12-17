import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { ProviderHostClient, ResetOutcome } from "../../shared/host-contract";

type Source = { accountId: string; email: string; hostId: string };
type Binding = Source & { outcome?: ResetOutcome };
type Result = { outcome: ResetOutcome } | { conflict: true };

export function codexReset(bb: BbPluginApi, host: ProviderHostClient) {
  const active = new Map<string, { accountId?: string; promise: Promise<Result> }>();

  return function reset(key: string, accountId: string | undefined, source: () => Promise<Source | undefined>) {
    const inProgress = active.get(key);
    if (inProgress) {
      return inProgress.accountId === accountId ? inProgress.promise : Promise.resolve({ conflict: true } as const);
    }

    async function run(): Promise<Result> {
      const storageKey = `codex-reset:${key}`;
      const saved = await bb.storage.kv.get<Binding>(storageKey);
      if (saved && accountId && saved.accountId !== accountId) return { conflict: true };
      if (saved?.outcome) return { outcome: saved.outcome };
      const target = saved ?? await source();
      if (!target) return { outcome: "sourceUnavailable" };
      if (!saved) await bb.storage.kv.set(storageKey, target);
      const result = await host.call("resetCodex", { email: target.email, key }, { hostId: target.hostId, timeoutMs: 20000 });
      if (saved && result.outcome === "sourceUnavailable") {
        throw new Error("The previous reset attempt remains unconfirmed.");
      }
      await bb.storage.kv.set(storageKey, { ...target, outcome: result.outcome });
      return result;
    }

    const promise = run().finally(() => active.delete(key));
    active.set(key, { accountId, promise });
    return promise;
  };
}
