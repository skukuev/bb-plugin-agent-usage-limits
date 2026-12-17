import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { isMachineIssueError, type AccountCard, type Machine, type MachineIssue, type Provider, type RefreshPolicy } from "../ui/limits-client";
import { assignLabel, matchesConnection, nonEmpty, resolveHostIdentity, type BbSdkProviderProfile, type KeySource, type UsageOk } from "./bb-sdk-identity";
import { mapSdkWindows, type LimitGroup } from "./bb-sdk-windows";

export type { BbSdkProviderProfile };

type Snapshot = {
  source?: string;
  updatedAt?: string;
  plan?: string;
  limits?: LimitGroup[];
};

type Connection = {
  accountId: string;
  label: string;
  identityKind: "email" | "account";
  keySource: KeySource;
  confirmedAt?: string;
  verified: boolean;
  reconnect?: boolean;
};

type State = {
  snapshots: Record<string, Snapshot>;
  connections: Record<string, Connection>;
  issues?: Record<string, MachineIssue["status"] | "cli-missing">;
  accountNumbers?: Record<string, number>;
  nextAccountNumber?: number;
  discoveredAt?: number;
};

type Host = Awaited<ReturnType<BbPluginApi["sdk"]["hosts"]["list"]>>[number];
type Options = {
  policy: RefreshPolicy;
  mode?: string;
  target?: string;
  listHosts?: () => Promise<Host[]>;
};

function accountCards(state: State, machines: Host[], offlineHosts: ReadonlySet<string>): AccountCard[] {
  const groups = new Map<string, AccountCard>();
  for (const host of machines) {
    const connection = state.connections[host.id];
    if (!connection) continue;
    const snapshot = state.snapshots[connection.accountId];
    const account = groups.get(connection.accountId) ?? {
      accountId: connection.accountId,
      account: { email: connection.label, identityKind: connection.identityKind, plan: snapshot?.plan },
      machines: [],
      limits: snapshot?.limits,
      updatedAt: snapshot?.updatedAt,
    };
    const verified = connection.verified && !connection.reconnect && !offlineHosts.has(host.id);
    const status: Machine["status"] = host.status !== "connected" ? "offline" : verified ? "active"
      : isMachineIssueError(state.issues?.[host.id]) ? "error" : "unverified";
    account.machines.push({ id: host.id, name: host.name, status, confirmedAt: connection.confirmedAt });
    groups.set(connection.accountId, account);
  }
  return [...groups.values()].filter(({ machines }) =>
    machines.some(({ status }) => status === "active")
    || machines.every(({ id, status }) => status !== "offline" && !offlineHosts.has(id) && !state.connections[id]?.reconnect))
    .sort((a, b) => a.account.email.localeCompare(b.account.email));
}

export function bbSdkProviderAccounts(bb: BbPluginApi, profile: BbSdkProviderProfile) {
  const storageKey = `provider-accounts:${profile.id}`;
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

  async function load(options: Options) {
    const state = await bb.storage.kv.get<State>(storageKey) ?? { snapshots: {}, connections: {} };
    const machines = (await (options.listHosts ? options.listHosts() : bb.sdk.hosts.list())).filter((host) => host.type === "persistent");
    for (const host of machines) {
      if (state.issues?.[host.id] === "cli-missing") delete state.connections[host.id];
      else if (host.status !== "connected" && state.connections[host.id]) offlineHosts.add(host.id);
    }
    return { state, machines };
  }

  function result(provider: Provider, state: State, machines: Host[], policy: RefreshPolicy): Provider {
    const accounts = accountCards(state, machines, offlineHosts);
    for (const account of accounts) {
      if (failures.has(account.accountId)) account.error = profile.quotaError;
    }
    const displayed = new Set(accounts.flatMap(({ machines }) => machines.map(({ id }) => id)));
    const machineIssues: MachineIssue[] = machines.flatMap(({ id, name, status }) => {
      const recordedIssue = state.issues?.[id];
      if (recordedIssue === "cli-missing") return [];
      if (status !== "connected") return displayed.has(id) || state.connections[id] ? [] : [{ id, name, status: "offline" }];
      const issue = recordedIssue ?? (!displayed.has(id) && (offlineHosts.has(id) || state.connections[id]?.reconnect)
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
    return {
      id: provider.id,
      name: provider.name,
      enabled: provider.enabled,
      accounts,
      machineIssues,
      hideWhenEmpty: true,
      automaticRefreshDue,
      retryInMs,
    };
  }

  function hasSavedAccounts(state: State, machines: Host[]): boolean {
    return accountCards(state, machines, offlineHosts).length > 0 || Object.keys(state.snapshots).length > 0;
  }

  async function current(provider: Provider, options: Options) {
    const { state, machines } = await load(options);
    if (!provider.enabled) {
      return { ...provider, hideWhenEmpty: true, noSubs: !hasSavedAccounts(state, machines) };
    }
    const view = result(provider, state, machines, options.policy);
    const hasErrors = Boolean(view.machineIssues?.some(({ status }) => isMachineIssueError(status)));
    const hasSubs = (view.accounts?.length ?? 0) > 0 && view.accounts!.some((a) => a.limits === undefined || a.limits.length > 0);
    return { ...view, noSubs: !hasSubs && !hasErrors };
  }

  async function poll(provider: Provider, options: Options, requested: number) {
    const { state, machines } = await load(options);
    const before = result(provider, state, machines, options.policy);
    if (requested !== generation || (options.mode === "retry" && failedAt === undefined)
      || ((options.mode === "automatic" || options.mode === "retry") && !before.automaticRefreshDue)) return before;

    const controller = new AbortController();
    active = controller;
    const signal = controller.signal;
    const forceRefresh = options.mode !== "automatic";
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
      for (const host of machines) {
        if (host.status !== "connected" && state.issues?.[host.id] === "cli-missing") issues[host.id] = "cli-missing";
      }
      const checked = new Set<string>();
      const hostCachedUsage = new Map<string, UsageOk>();
      const hostPlans = new Map<string, string>();
      await Promise.all(machines.filter(({ status }) => status === "connected").map(async ({ id: hostId }) => {
        const resolved = await resolveHostIdentity(bb, profile, hostId, signal);
        if (resolved.status === "signed-in") {
          checked.add(hostId);
          const label = resolved.email ?? assignLabel(state, resolved.accountId, profile.displayName);
          state.connections[hostId] = {
            accountId: resolved.accountId,
            label,
            identityKind: resolved.identityKind,
            keySource: resolved.keySource,
            verified: true,
            confirmedAt: new Date().toISOString(),
          };
          if (resolved.cachedUsage) hostCachedUsage.set(hostId, resolved.cachedUsage);
          if (resolved.plan) hostPlans.set(hostId, resolved.plan);
        } else if (resolved.status === "signed-out" || resolved.status === "cli-missing") {
          checked.add(hostId);
          delete state.connections[hostId];
          issues[hostId] = resolved.status;
        } else {
          if (state.connections[hostId]) state.connections[hostId].verified = false;
          issues[hostId] = resolved.status;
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
          let usage: UsageOk | undefined;
          if (!forceRefresh && hostCachedUsage.has(host.id)) {
            usage = hostCachedUsage.get(host.id);
          } else {
            const response = await bb.sdk.system.usageLimits({
              hostId: host.id,
              providerId: profile.bbProviderId,
              refresh: forceRefresh,
              signal,
            }).catch(() => undefined);
            const raw = response?.[profile.bbProviderId];
            if (raw?.status === "ok") usage = raw as UsageOk;
          }
          if (usage) {
            if (!matchesConnection(usage, state.connections[host.id]?.keySource, account.accountId)) continue;
            state.snapshots[account.accountId] = {
              source: host.id,
              plan: nonEmpty(usage.planLabel) ?? hostPlans.get(host.id) ?? snapshot?.plan,
              limits: mapSdkWindows(usage.windows, profile.defaultGroupName),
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
      const verified = accounts.some((account) => account.machines.some((machine) => machine.status === "active"));
      const discoveryFailed = !verified && Object.values(issues).some((status) => isMachineIssueError(status));
      failedAt = failures.size || discoveryFailed ? Date.now() : undefined;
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
