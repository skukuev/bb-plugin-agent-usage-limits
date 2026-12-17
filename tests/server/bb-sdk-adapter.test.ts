import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { BbPluginApi, PluginHttpHandler } from "@get-bb/plugin-sdk";
import { mapSdkWindows } from "../../src/server/providers/bb-sdk-windows";
import { registerUsageLimits } from "../../src/server/index";
import type { AccountCard, Provider, SubscriptionsConfig } from "../../src/shared/types";

type HostState = {
  providerId: string;
  status: "ready" | "not_installed" | "unauthenticated" | "expired" | "unsupported_version" | "unknown";
  accountEmail: string | null;
  planLabel: string | null;
};

type UsageEntry =
  | {
    status: "ok";
    accountEmail: string | null;
    accountKey?: string | null;
    planLabel: string | null;
    windows: Array<{
      label: string;
      usedPercent: number;
      resetsAt: string | null;
      kind?: string;
      model?: string;
      cost?: { limitUsdCents: number; usedUsdCents: number };
    }>;
  }
  | { status: "not_installed" | "unauthenticated" | "expired" }
  | { status: "error"; message: string; accountEmail: string | null; planLabel: string | null; accountKey?: string | null };

function setup({
  machines = [
    { id: "server", name: "Server", status: "connected", type: "persistent" },
    { id: "laptop", name: "Laptop", status: "connected", type: "persistent" },
  ],
  states = {} as Record<string, HostState[]>,
  usages = {} as Record<string, Record<string, UsageEntry>>,
  storage = new Map<string, unknown>(),
} = {}) {
  const app = new Hono();
  const disposers: Array<() => void> = [];
  const stateCalls: Array<{ hostId?: string; providerId?: string }> = [];
  const usageCalls: Array<{ hostId?: string; providerId?: string; refresh?: boolean }> = [];
  const notifications: Array<{ title: string; body?: string }> = [];

  const bb = {
    http: { route: (method: string, path: string, handler: PluginHttpHandler) => app.on(method, path, handler) },
    sdk: {
      hosts: { list: async () => machines, get: async () => machines[0] },
      plugins: {
        callRpc: async (args: { input: { title: string; body?: string } }) => {
          notifications.push(args.input);
          return { ok: true as const, channels: ["web" as const] };
        },
      },
      system: {
        providerStates: async (args: { hostId?: string; providerId?: string }) => {
          stateCalls.push({ hostId: args.hostId, providerId: args.providerId });
          return { providers: states[args.hostId ?? ""] ?? [] };
        },
        usageLimits: async (args: { hostId?: string; providerId?: string; refresh?: boolean }) => {
          usageCalls.push({ hostId: args.hostId, providerId: args.providerId, refresh: args.refresh });
          return usages[args.hostId ?? ""] ?? {};
        },
      },
    },
    storage: {
      kv: {
        get: async (key: string) => {
          const value = storage.get(key);
          return value === undefined ? undefined : structuredClone(value);
        },
        set: async (key: string, value: unknown) => {
          storage.set(key, structuredClone(value));
        },
      },
    },
    hosts: { experimental_client: () => ({ call: async () => ({ status: "cli-missing" }) }) },
    onDispose: (fn: () => void) => { disposers.push(fn); },
  } as unknown as BbPluginApi;

  registerUsageLimits(bb, { subscriptions: { schedule: () => () => {} } });

  return {
    app,
    storage,
    stateCalls,
    usageCalls,
    notifications,
    dispose: () => disposers.forEach((fn) => fn()),
    async refresh(query = "", provider = "claude-code") {
      const res = await app.request(`/api/limits/${provider}${query}`);
      assert.equal(res.status, 200);
      return res.json() as Promise<Provider & { accounts: AccountCard[] }>;
    },
    async providers() {
      const res = await app.request("/api/providers");
      assert.equal(res.status, 200);
      return res.json() as Promise<{ providers: Array<Provider & { accounts: AccountCard[] }>; subscriptions: SubscriptionsConfig }>;
    },
  };
}

test("mapSdkWindows раскладывает окна по моделям, нормализует длительности и пропускает extra_usage с cost", () => {
  const groups = mapSdkWindows([
    { label: "Current session", kind: "five-hour", usedPercent: 25, resetsAt: "2026-12-17T05:00:00Z" },
    { label: "Weekly limit", kind: "weekly", usedPercent: 40, resetsAt: "2026-12-23T00:00:00Z" },
    { label: "Sonnet weekly", model: "Sonnet", kind: "weekly", usedPercent: 10, resetsAt: "2026-12-23T00:00:00Z" },
    { label: "Opus: 7d", usedPercent: 80, resetsAt: null },
    { label: "Extra usage", kind: "monthly", usedPercent: 15, resetsAt: null, cost: { usedUsdCents: 150, limitUsdCents: 1000 } },
    { label: "Custom pool", usedPercent: 5, resetsAt: null },
  ], "Claude Code");

  assert.deepEqual(groups.map((g) => g.name), ["Claude Code", "Opus", "Sonnet"]);
  assert.deepEqual(groups[0].windows.map((w) => [w.label, w.remainingPercent]), [
    ["5 ч", 75],
    ["1 нед", 60],
    ["Неизвестно", 95],
  ]);
  assert.deepEqual(groups[1].windows.map((w) => [w.label, w.remainingPercent]), [["1 нед", 20]]);
  assert.deepEqual(groups[2].windows.map((w) => [w.label, w.remainingPercent]), [["1 нед", 90]]);
});

test("Claude Code проверяет входы через providerStates, склеивает машины по email и управляет refresh", async () => {
  const api = setup({
    states: {
      server: [{ providerId: "claude-code", status: "ready", accountEmail: "dev@example.test", planLabel: "Max" }],
      laptop: [{ providerId: "claude-code", status: "ready", accountEmail: "DEV@example.test", planLabel: "Max" }],
    },
    usages: {
      server: {
        "claude-code": {
          status: "ok",
          accountEmail: "dev@example.test",
          planLabel: "Max",
          windows: [
            { label: "Current session", kind: "five-hour", usedPercent: 30, resetsAt: "2026-12-17T05:00:00Z" },
            { label: "Weekly limit", kind: "weekly", usedPercent: 15, resetsAt: "2026-12-23T00:00:00Z" },
          ],
        },
      },
      laptop: {
        "claude-code": {
          status: "ok",
          accountEmail: "dev@example.test",
          planLabel: "Max",
          windows: [],
        },
      },
    },
  });
  try {
    const auto = await api.refresh("?mode=automatic");
    assert.equal(auto.accounts.length, 1);
    assert.equal(auto.accounts[0].account.email, "dev@example.test");
    assert.equal(auto.accounts[0].account.identityKind, "email");
    assert.equal(auto.accounts[0].account.plan, "Max");
    assert.deepEqual(auto.accounts[0].machines.map((m) => m.name).sort(), ["Laptop", "Server"]);
    assert.equal(api.stateCalls.length, 2);
    // Квоты читаются только с 1 машины и с refresh: false при автоопросе
    assert.equal(api.usageCalls.length, 1);
    assert.equal(api.usageCalls[0].refresh, false);

    // Ручное обновление передаёт refresh: true
    await api.refresh();
    assert.equal(api.usageCalls.length, 2);
    assert.equal(api.usageCalls[1].refresh, true);
  } finally {
    api.dispose();
  }
});

test("склеивает машины по accountKey с постоянной меткой #N и разделяет анонимные машины при обоих null", async () => {
  const storage = new Map<string, unknown>();
  const sharedKeyMachines = [
    { id: "m1", name: "M1", status: "connected", type: "persistent" },
    { id: "m2", name: "M2", status: "connected", type: "persistent" },
    { id: "m3", name: "M3", status: "connected", type: "persistent" },
  ];
  const states: Record<string, HostState[]> = {
    m1: [{ providerId: "claude-code", status: "ready", accountEmail: null, planLabel: "Pro" }],
    m2: [{ providerId: "claude-code", status: "ready", accountEmail: null, planLabel: "Pro" }],
    m3: [{ providerId: "claude-code", status: "ready", accountEmail: null, planLabel: "Ultra" }],
  };
  const usages: Record<string, Record<string, UsageEntry>> = {
    m1: {
      "claude-code": {
        status: "ok",
        accountEmail: null,
        accountKey: "anthropic:org-shared",
        planLabel: "Pro",
        windows: [{ label: "Current session", kind: "five-hour", usedPercent: 20, resetsAt: null }],
      },
    },
    m2: {
      "claude-code": {
        status: "ok",
        accountEmail: null,
        accountKey: "anthropic:org-shared",
        planLabel: "Pro",
        windows: [{ label: "Current session", kind: "five-hour", usedPercent: 20, resetsAt: null }],
      },
    },
    m3: {
      "claude-code": {
        status: "ok",
        accountEmail: null,
        accountKey: null,
        planLabel: "Ultra",
        windows: [{ label: "Weekly limit", kind: "weekly", usedPercent: 50, resetsAt: null }],
      },
    },
  };

  const first = setup({ machines: sharedKeyMachines, states, usages, storage });
  try {
    const res = await first.refresh("?mode=automatic");
    assert.equal(res.accounts.length, 2);
    const shared = res.accounts.find((a) => a.machines.length === 2)!;
    const anon = res.accounts.find((a) => a.machines.length === 1)!;
    assert.match(shared.account.email, /^Claude Code #[12]$/);
    assert.match(anon.account.email, /^Claude Code #[12]$/);
    assert.notEqual(shared.account.email, anon.account.email);
    assert.equal(shared.account.identityKind, "account");
    assert.equal(anon.account.identityKind, "account");
    assert.ok(!shared.account.email.includes("anthropic:org-shared"));

    // Подписка сохраняется по метке #N
    const subRes = await first.app.request("/api/subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        providerId: "claude-code",
        accountId: shared.accountId,
        email: shared.account.email,
        cycle: "monthly",
        date: "2026-12-25",
      }),
    });
    assert.equal(subRes.status, 200);
    const overview = await first.providers();
    const row = overview.subscriptions.accounts.find((a) => a.accountId === shared.accountId);
    assert.equal(row?.email, shared.account.email);
    assert.equal(row?.activeUntil, "2026-12-25");

    // После перезапуска номера #N сохраняются
    const second = setup({ machines: sharedKeyMachines, states, usages, storage });
    try {
      const restarted = await second.refresh("?mode=automatic");
      assert.equal(restarted.accounts.find((a) => a.accountId === shared.accountId)?.account.email, shared.account.email);
      assert.equal(restarted.accounts.find((a) => a.accountId === anon.accountId)?.account.email, anon.account.email);
    } finally {
      second.dispose();
    }
  } finally {
    first.dispose();
  }
});

test("мапит статусы BB SDK: скрывает not_installed/отсутствие плагина, показывает expired как ошибку", async () => {
  const api = setup({
    machines: [
      { id: "disabled-host", name: "Disabled", status: "connected", type: "persistent" },
      { id: "expired-host", name: "Expired", status: "connected", type: "persistent" },
      { id: "signed-out-host", name: "SignedOut", status: "connected", type: "persistent" },
    ],
    states: {
      "disabled-host": [],
      "expired-host": [{ providerId: "claude-code", status: "expired", accountEmail: null, planLabel: null }],
      "signed-out-host": [{ providerId: "claude-code", status: "unauthenticated", accountEmail: null, planLabel: null }],
    },
  });
  try {
    const res = await api.refresh();
    assert.equal(res.accounts.length, 0);
    assert.deepEqual(res.machineIssues, [
      { id: "expired-host", name: "Expired", status: "session-expired" },
      { id: "signed-out-host", name: "SignedOut", status: "signed-out" },
    ]);
  } finally {
    api.dispose();
  }
});

test("OpenCode Go тихо скрывает BYOK (unauthenticated), читает 3 окна и поддерживает #N для анонимных машин и accountKey", async () => {
  // 1. BYOK (unauthenticated) без подписки Go — тихо скрыто, без ошибок и карточек
  const byok = setup({
    machines: [{ id: "byok-host", name: "BYOK", status: "connected", type: "persistent" }],
    states: {
      "byok-host": [{ providerId: "acp-opencode", status: "unauthenticated", accountEmail: null, planLabel: null }],
    },
  });
  try {
    const res = await byok.refresh("", "acp-opencode");
    assert.equal(res.accounts.length, 0);
    assert.deepEqual(res.machineIssues, []);
    assert.equal(res.hideWhenEmpty, true);
    const overview = await byok.providers();
    assert.equal(overview.providers.find((p) => p.id === "acp-opencode")?.noSubs, true);
  } finally {
    byok.dispose();
  }

  // 2. 3 окна (5 ч, 1 нед, 1 мес), пропуск cost, склейка по accountKey и раздельные анонимные карточки
  const go = setup({
    machines: [
      { id: "m1", name: "M1", status: "connected", type: "persistent" },
      { id: "m2", name: "M2", status: "connected", type: "persistent" },
      { id: "m3", name: "M3", status: "connected", type: "persistent" },
    ],
    states: {
      m1: [{ providerId: "acp-opencode", status: "ready", accountEmail: null, planLabel: "Go Plus" }],
      m2: [{ providerId: "acp-opencode", status: "ready", accountEmail: null, planLabel: "Go Plus" }],
      m3: [{ providerId: "acp-opencode", status: "ready", accountEmail: null, planLabel: "Go" }],
    },
    usages: {
      m1: {
        "acp-opencode": {
          status: "ok",
          accountEmail: null,
          accountKey: "opencode:org-1",
          planLabel: "Go Plus",
          windows: [
            { label: "5-hour window", kind: "five-hour", usedPercent: 10, resetsAt: "2026-12-17T05:00:00Z" },
            { label: "Weekly window", kind: "weekly", usedPercent: 35, resetsAt: "2026-12-23T00:00:00Z" },
            { label: "Monthly window", kind: "monthly", usedPercent: 55, resetsAt: "2027-01-01T00:00:00Z" },
            { label: "Extra usage", kind: "monthly", usedPercent: 5, resetsAt: null, cost: { usedUsdCents: 50, limitUsdCents: 1000 } },
          ],
        },
      },
      m2: {
        "acp-opencode": {
          status: "ok",
          accountEmail: null,
          accountKey: "opencode:org-1",
          planLabel: "Go Plus",
          windows: [],
        },
      },
      m3: {
        "acp-opencode": {
          status: "ok",
          accountEmail: null,
          accountKey: null,
          planLabel: "Go",
          windows: [
            { label: "Monthly window", kind: "monthly", usedPercent: 20, resetsAt: "2027-01-01T00:00:00Z" },
          ],
        },
      },
    },
  });
  try {
    const res = await go.refresh("?mode=automatic", "acp-opencode");
    assert.equal(res.accounts.length, 2);
    const shared = res.accounts.find((a) => a.machines.length === 2)!;
    const anon = res.accounts.find((a) => a.machines.length === 1)!;
    assert.match(shared.account.email, /^OpenCode Go #[12]$/);
    assert.match(anon.account.email, /^OpenCode Go #[12]$/);
    assert.notEqual(shared.account.email, anon.account.email);
    assert.equal(shared.account.plan, "Go Plus");
    assert.equal(shared.limits?.length, 1);
    assert.equal(shared.limits?.[0].name, "OpenCode Go");
    assert.deepEqual(shared.limits?.[0].windows.map((w) => [w.label, w.remainingPercent]), [
      ["5 ч", 90],
      ["1 нед", 65],
      ["1 мес", 45],
    ]);

    // Подписка сохраняется в Subscriptions по метке OpenCode Go #N
    const saveSub = await go.app.request("/api/subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        providerId: "acp-opencode",
        accountId: anon.accountId,
        email: anon.account.email,
        cycle: "monthly",
        date: "2026-12-28",
      }),
    });
    assert.equal(saveSub.status, 200);
    const overview = await go.providers();
    assert.equal(overview.providers.find((p) => p.id === "acp-opencode")?.noSubs, false);
    const row = overview.subscriptions.accounts.find((a) => a.accountId === anon.accountId);
    assert.equal(row?.email, anon.account.email);
    assert.equal(row?.activeUntil, "2026-12-28");
  } finally {
    go.dispose();
  }
});
