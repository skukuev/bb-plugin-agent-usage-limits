import { createHash } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { isMachineIssueError, type AccountCard, type LimitGroup, type Machine, type MachineIssue, type Provider, type RefreshPolicy } from "../../shared/types";
import { assignLabel, type KeySource } from "./bb-sdk-identity";

export type QuotaSnapshot = {
  plan?: string;
  region?: string;
  limits: LimitGroup[];
  resets?: Provider["resets"];
};

export type ProbeOutcome =
  | {
    status: "signed-in";
    accountId: string;
    label?: string;
    identityKind?: "email" | "account";
    keySource?: KeySource;
    plan?: string;
    cachedQuota?: QuotaSnapshot;
  }
  | { status: "cli-missing" | "signed-out" | "session-expired" | "email-unavailable" | "profile-unavailable" };

export type AccountSource = {
  storageKey: string;
  displayName: string;
  quotaError: string;
  hideWhenEmpty?: boolean;
  noSubsBeforeDiscovery?: boolean;
  probeHost(hostId: string, signal: AbortSignal): Promise<ProbeOutcome>;
  readQuota(args: {
    hostId: string;
    accountId: string;
    label: string;
    keySource?: KeySource;
    forceRefresh: boolean;
    cachedQuota?: QuotaSnapshot;
    signal: AbortSignal;
  }): Promise<QuotaSnapshot | undefined>;
};

type Snapshot = {
  source?: string;
  updatedAt?: string;
  plan?: string;
  region?: string;
  limits?: LimitGroup[];
  resets?: Provider["resets"];
};

type StoredConnection = {
  accountId?: string;
  label?: string;
  email?: string;
  identityKind?: "email" | "account";
  keySource?: KeySource;
  confirmedAt?: string;
  verified: boolean;
  reconnect?: boolean;
};

type State = {
  snapshots: Record<string, Snapshot>;
  connections: Record<string, StoredConnection>;
  issues?: Record<string, MachineIssue["status"] | "cli-missing">;
  accountNumbers?: Record<string, number>;
  nextAccountNumber?: number;
  discoveredAt?: number;
};

type Host = Awaited<ReturnType<BbPluginApi["sdk"]["hosts"]["list"]>>[number];
export type PollOptions = {
  policy: RefreshPolicy;
  mode?: string;
  target?: string;
  listHosts?: () => Promise<Host[]>;
};

function hashEmail(email: string) {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

function connectionInfo(connection: StoredConnection) {
  const label = connection.label ?? connection.email ?? "";
  const accountId = connection.accountId ?? hashEmail(label);
  const identityKind = connection.identityKind ?? "email";
  return { accountId, label, identityKind, keySource: connection.keySource };
}

function accountCards(state: State, machines: Host[], offlineHosts: ReadonlySet<string>): AccountCard[] {
  const groups = new Map<string, AccountCard>();
  for (const host of machines) {
    const connection = state.connections[host.id];
    if (!connection) continue;
    const { accountId, label, identityKind } = connectionInfo(connection);
    const snapshot = state.snapshots[accountId];
    const account = groups.get(accountId) ?? {
      accountId,
      account: {
        email: label,
        ...(identityKind === "account" ? { identityKind } : connection.identityKind ? { identityKind } : {}),
        plan: snapshot?.plan,
        region: snapshot?.region,
      },
      machines: [],
      limits: snapshot?.limits,
      resets: snapshot?.resets,
      updatedAt: snapshot?.updatedAt,
    };
    const verified = connection.verified && !connection.reconnect && !offlineHosts.has(host.id);
    const status: Machine["status"] = host.status !== "connected" ? "offline" : verified ? "active"
      : isMachineIssueError(state.issues?.[host.id]) ? "error" : "unverified";
    account.machines.push({ id: host.id, name: host.name, status, confirmedAt: connection.confirmedAt });
    groups.set(accountId, account);
  }
  return [...groups.values()].filter(({ machines }) =>
    machines.some(({ status }) => status === "active")
    || machines.every(({ id, status }) => status !== "offline" && !offlineHosts.has(id) && !state.connections[id]?.reconnect))
    .sort((a, b) => a.account.email.localeCompare(b.account.email));
}

export function accountPoller(bb: BbPluginApi, source: AccountSource) {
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

  async function load(options: PollOptions) {
    const state = await bb.storage.kv.get<State>(source.storageKey) ?? { snapshots: {}, connections: {} };
    const machines = (await (options.listHosts ? options.listHosts() : bb.sdk.hosts.list())).filter((host) => host.type === "persistent");
    for (const host of machines) {
      if (state.issues?.[host.id] === "cli-missing") delete state.connections[host.id];
      else if (host.status !== "connected" && state.connections[host.id]) offlineHosts.add(host.id);
    }
    return { state, machines };
  }

  function hasSavedAccounts(state: State, machines: Host[]): boolean {
    return accountCards(state, machines, offlineHosts).length > 0 || Object.keys(state.snapshots).length > 0;
  }

  function result(provider: Provider, state: State, machines: Host[], policy: RefreshPolicy): Provider {
    const accounts = accountCards(state, machines, offlineHosts);
    for (const account of accounts) {
      if (failures.has(account.accountId)) account.error = source.quotaError;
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
      ...(source.hideWhenEmpty ? { hideWhenEmpty: true } : {}),
      accounts,
      machineIssues,
      automaticRefreshDue,
      retryInMs,
    };
  }

  async function current(provider: Provider, options: PollOptions) {
    const { state, machines } = await load(options);
    const knownDiscovery = source.noSubsBeforeDiscovery || state.discoveredAt !== undefined;
    if (!provider.enabled) {
      return {
        ...provider,
        ...(source.hideWhenEmpty ? { hideWhenEmpty: true } : {}),
        noSubs: knownDiscovery && !hasSavedAccounts(state, machines),
      };
    }
    const view = result(provider, state, machines, options.policy);
    const hasErrors = Boolean(view.machineIssues?.some(({ status }) => isMachineIssueError(status)));
    const hasSubs = (view.accounts?.length ?? 0) > 0 && view.accounts!.some((a) => a.limits === undefined || a.limits.length > 0);
    return { ...view, noSubs: knownDiscovery && !hasSubs && !hasErrors };
  }

  async function poll(provider: Provider, options: PollOptions, requested: number) {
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
      const hostCachedQuota = new Map<string, QuotaSnapshot>();
      const hostPlans = new Map<string, string>();
      await Promise.all(machines.filter(({ status }) => status === "connected").map(async ({ id: hostId }) => {
        const probe = await source.probeHost(hostId, signal);
        if (probe.status === "signed-in") {
          checked.add(hostId);
          const label = probe.label ?? assignLabel(state, probe.accountId, source.displayName);
          state.connections[hostId] = {
            accountId: probe.accountId,
            label,
            email: label,
            identityKind: probe.identityKind ?? "email",
            keySource: probe.keySource,
            verified: true,
            confirmedAt: new Date().toISOString(),
          };
          if (probe.cachedQuota) hostCachedQuota.set(hostId, probe.cachedQuota);
          if (probe.plan) hostPlans.set(hostId, probe.plan);
        } else if (probe.status === "signed-out" || probe.status === "cli-missing") {
          checked.add(hostId);
          delete state.connections[hostId];
          issues[hostId] = probe.status;
        } else {
          if (state.connections[hostId]) state.connections[hostId].verified = false;
          issues[hostId] = probe.status;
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
          const conn = state.connections[host.id];
          const quota = await source.readQuota({
            hostId: host.id,
            accountId: account.accountId,
            label: account.account.email,
            keySource: conn?.keySource,
            forceRefresh,
            cachedQuota: hostCachedQuota.get(host.id),
            signal,
          }).catch(() => undefined);
          if (quota) {
            state.snapshots[account.accountId] = {
              source: host.id,
              plan: quota.plan ?? hostPlans.get(host.id) ?? snapshot?.plan,
              region: quota.region,
              limits: quota.limits,
              resets: quota.resets,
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
      await bb.storage.kv.set(source.storageKey, state);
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

  function refresh(provider: Provider, options: PollOptions): Promise<Provider> {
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

  async function lastQuotaSource(options: PollOptions) {
    const { state, machines } = await load(options);
    const cards = accountCards(state, machines, offlineHosts).filter((card) =>
      card.machines.some((machine) => machine.status === "active"));
    const card = options.target ? cards.find((entry) => entry.accountId === options.target)
      : cards.length === 1 ? cards[0] : undefined;
    if (!card) return undefined;
    const lastHost = state.snapshots[card.accountId]?.source;
    if (!lastHost || !card.machines.some((machine) => machine.id === lastHost && machine.status === "active")) return undefined;
    return { accountId: card.accountId, email: card.account.email, hostId: lastHost };
  }

  return { current, refresh, cancel, lastQuotaSource };
}
