import { createHash } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { antigravityContract } from "./antigravity-contract";
import type { AccountCard, Machine, MachineIssue, Provider, RefreshPolicy } from "../ui/limits-client";

function accountId(email: string) {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

type Snapshot = {
  source?: string;
  updatedAt?: string;
  plan?: string;
  limits?: Provider["limits"];
};

type Connection = {
  email: string;
  confirmedAt?: string;
  verified: boolean;
  reconnect?: boolean;
};

type State = {
  snapshots: Record<string, Snapshot>;
  connections: Record<string, Connection>;
  issues?: Record<string, MachineIssue["status"]>;
  discoveredAt?: number;
};

type Host = Awaited<ReturnType<BbPluginApi["sdk"]["hosts"]["list"]>>[number];
type Options = { serverHostId?: string | null; policy: RefreshPolicy; mode?: string; target?: string };

const storageKey = "antigravity-accounts";
const quotaError = "Antigravity CLI не вернул квоты. Проверьте вход через Google Account и agy usage --json.";

function accountCards(state: State, machines: Host[], offlineHosts: ReadonlySet<string>): AccountCard[] {
  const groups = new Map<string, AccountCard>();
  for (const host of machines) {
    const connection = state.connections[host.id];
    if (!connection) continue;
    const id = accountId(connection.email);
    const snapshot = state.snapshots[id];
    const account = groups.get(id) ?? {
      accountId: id,
      account: { email: connection.email, plan: snapshot?.plan },
      machines: [],
      limits: snapshot?.limits,
      updatedAt: snapshot?.updatedAt,
    };
    const verified = connection.verified && !connection.reconnect && !offlineHosts.has(host.id);
    const status: Machine["status"] = host.status !== "connected" ? "offline" : verified ? "active" : "unverified";
    account.machines.push({ id: host.id, name: host.name, status, confirmedAt: connection.confirmedAt });
    groups.set(id, account);
  }
  return [...groups.values()].filter(({ machines }) =>
    machines.some(({ status }) => status === "active") || machines.every(({ id, status }) => status !== "offline" && !offlineHosts.has(id) && !state.connections[id]?.reconnect))
    .sort((a, b) => a.account.email.localeCompare(b.account.email));
}

function legacyState(provider: Provider, serverHostId?: string | null): State {
  const state: State = { snapshots: {}, connections: {} };
  const email = provider.account?.email?.trim();
  if (email) {
    state.snapshots[accountId(email)] = { plan: provider.account?.plan, updatedAt: provider.updatedAt, limits: provider.limits };
    if (serverHostId) state.connections[serverHostId] = { email, verified: false };
  }
  return state;
}

export function antigravityAccounts(bb: BbPluginApi) {
  const client = bb.hosts.experimental_client({ contract: antigravityContract });
  let failures = new Set<string>();
  let failedAt: number | undefined;
  let active: AbortController | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let generation = 0;
  let pending = new Map<string, Promise<Provider>>();
  const offlineHosts = new Set<string>();

  function cancel() {
    generation++;
    active?.abort();
    pending = new Map();
    failures = new Set();
    failedAt = undefined;
  }

  async function load(provider: Provider, options: Options) {
    const state = await bb.storage.kv.get<State>(storageKey) ?? legacyState(provider, options.serverHostId);
    const machines = (await bb.sdk.hosts.list()).filter((host) => host.type === "persistent");
    for (const host of machines) {
      if (host.status !== "connected" && state.connections[host.id]) offlineHosts.add(host.id);
    }
    return { state, machines };
  }

  function result(provider: Provider, state: State, machines: Host[], policy: RefreshPolicy): Provider {
    const accounts = accountCards(state, machines, offlineHosts);
    for (const account of accounts) {
      if (failures.has(account.accountId)) account.error = quotaError;
    }
    const displayed = new Set(accounts.flatMap(({ machines }) => machines.map(({ id }) => id)));
    const machineIssues: MachineIssue[] = machines.flatMap(({ id, name, status }) => {
      if (status !== "connected") return displayed.has(id) || state.connections[id] ? [] : [{ id, name, status: "offline" }];
      const issue = state.issues?.[id] ?? (!displayed.has(id) && (offlineHosts.has(id) || state.connections[id]?.reconnect)
        ? "profile-unavailable" : undefined);
      return issue ? [{ id, name, status: issue }] : [];
    });
    const retryInMs = failedAt !== undefined && policy.retrySeconds > 0
      ? Math.max(0, policy.retrySeconds * 1000 - (Date.now() - failedAt)) : undefined;
    const oldest = accounts.length ? Math.min(...accounts.map(({ updatedAt }) => Date.parse(updatedAt ?? "") || 0))
      : state.discoveredAt ?? 0;
    const automaticRefreshDue = active !== undefined || (failedAt !== undefined
      ? retryInMs === 0
      : !state.discoveredAt || Date.now() - oldest >= policy.freshnessSeconds * 1000);
    return { id: provider.id, name: provider.name, enabled: provider.enabled, accounts, machineIssues, automaticRefreshDue, retryInMs };
  }

  async function current(provider: Provider, options: Options) {
    if (!provider.enabled) return provider;
    const { state, machines } = await load(provider, options);
    return result(provider, state, machines, options.policy);
  }

  async function poll(provider: Provider, options: Options, requested: number) {
    const { state, machines } = await load(provider, options);
    const before = result(provider, state, machines, options.policy);
    if (requested !== generation || (options.mode === "retry" && failedAt === undefined) ||
      ((options.mode === "automatic" || options.mode === "retry") && !before.automaticRefreshDue)) return before;

    const controller = new AbortController();
    active = controller;
    const signal = controller.signal;
    try {
      const present = new Set(machines.map(({ id }) => id));
      for (const id of Object.keys(state.connections)) {
        if (!present.has(id)) {
          delete state.connections[id];
          offlineHosts.delete(id);
        } else if (offlineHosts.has(id)) {
          state.connections[id].reconnect = true;
        }
      }
      const issues: NonNullable<State["issues"]> = {};
      const checked = new Set<string>();
      await Promise.all(machines.filter(({ status }) => status === "connected").map(async ({ id }) => {
        const profile = await client.call("profile", {}, { hostId: id, signal, timeoutMs: 12000 }).catch(() => undefined);
        if (profile?.status === "signed-in") {
          checked.add(id);
          state.connections[id] = { email: profile.email, verified: true, confirmedAt: new Date().toISOString() };
        } else if (profile?.status === "signed-out") {
          checked.add(id);
          delete state.connections[id];
          issues[id] = "signed-out";
        } else {
          if (state.connections[id]) state.connections[id].verified = false;
          issues[id] = profile?.status ?? "profile-unavailable";
        }
      }));
      signal.throwIfAborted();
      const awaitingConfirmation = new Set([...offlineHosts].filter((id) => !checked.has(id)));

      const accounts = accountCards(state, machines, awaitingConfirmation);
      const nextFailures = new Set(accounts.filter(({ accountId }) => failures.has(accountId)).map(({ accountId }) => accountId));
      await Promise.all(accounts.map(async (account) => {
        if (options.target && options.target !== account.accountId) return;
        const snapshot = state.snapshots[account.accountId];
        const candidates = account.machines.filter(({ status }) => status === "active")
          .sort((a, b) => Number(b.id === snapshot?.source) - Number(a.id === snapshot?.source));
        for (const host of candidates) {
          signal.throwIfAborted();
          const quota = await client.call("quota", { email: account.account.email }, { hostId: host.id, signal, timeoutMs: 30000 }).catch(() => undefined);
          if (quota?.status === "ok") {
            state.snapshots[account.accountId] = {
              source: host.id,
              plan: quota.plan ?? snapshot?.plan,
              limits: quota.limits,
              updatedAt: new Date().toISOString(),
            };
            nextFailures.delete(account.accountId);
            return;
          }
        }
        nextFailures.add(account.accountId);
      }));
      signal.throwIfAborted();
      state.issues = issues;
      state.discoveredAt = Date.now();
      await bb.storage.kv.set(storageKey, state);
      if (signal.aborted) return before;
      for (const id of checked) offlineHosts.delete(id);
      failures = nextFailures;
      failedAt = failures.size || Object.values(issues).some((issue) => issue !== "signed-out") ? Date.now() : undefined;
    } catch (error) {
      if (signal.aborted) return before;
      throw error;
    } finally {
      if (active === controller) active = undefined;
    }
    return result(provider, state, machines, options.policy);
  }

  function refresh(provider: Provider, options: Options): Promise<Provider> {
    if (!provider.enabled) return Promise.resolve(provider);
    const key = options.target ?? "";
    const existing = pending.get(key);
    if (existing) return existing;
    const requested = generation;
    const job = queue.then(() => poll(provider, options, requested));
    queue = job.catch(() => {});
    pending.set(key, job);
    void job.finally(() => {
      if (pending.get(key) === job) pending.delete(key);
    }).catch(() => {});
    return job;
  }

  return { current, refresh, cancel };
}
