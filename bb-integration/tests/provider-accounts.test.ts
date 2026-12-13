import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Hono } from "hono";
import type { BbPluginApi, PluginHttpHandler } from "@get-bb/plugin-sdk";
import { registerUsageLimits } from "../server";
import type { AccountCard, Provider } from "../../ui/limits-client";

type Antigravity = Provider & { accounts: AccountCard[] };

function machine(id: string, status = "connected", type = "persistent") {
  return { id, name: id, status, type };
}

function setup(t: TestContext, {
  machines = [machine("server"), machine("laptop"), machine("desktop"), machine("sandbox", "connected", "ephemeral")],
  emails = { server: "account@example.test", laptop: "Account@example.test", desktop: "other@example.test" } as Record<string, string>,
  quotas = { server: 20, laptop: 88, desktop: 70 } as Record<string, number>,
  legacy = {},
  policy = { freshnessSeconds: 120, retrySeconds: 0 },
  providerIds = ["agy"],
  profiles = {} as Record<string, "cli-missing" | "profile-unavailable">,
  consume = async (_hostId: string): Promise<{ outcome: string }> => ({ outcome: "reset" }),
} = {}) {
  const calls: string[] = [];
  const app = new Hono();
  const storage = new Map<string, unknown>();
  const bb = {
    http: {
      route: (method: string, path: string, handler: PluginHttpHandler) => app.on(method, path, handler),
      experimental_caller: () => ({ kind: "owner", serverHostId: "server" }),
    },
    sdk: { hosts: { list: async () => machines, get: async () => machines[0] } },
    storage: { kv: {
      get: async (key: string) => storage.get(key),
      set: async (key: string, value: unknown) => { storage.set(key, structuredClone(value)); },
    } },
    hosts: { experimental_client: () => ({ call: async (method: string, input: { provider: string }, { hostId }: { hostId: string }) => {
      if (method === "resetCodex") return consume(hostId);
      if (method === "profile") {
        if (profiles[hostId]) return { status: profiles[hostId] };
        return emails[hostId] ? { status: "signed-in", email: emails[hostId] } : { status: "signed-out" };
      }
      calls.push(hostId);
      if (quotas[hostId] === undefined) throw new Error("Quota unavailable");
      return { status: "ok", region: input.provider === "kimi" ? "Международный" : undefined, limits: [{ name: "Models", windows: [{ remainingCount: quotas[hostId] }] }] };
    } }) },
    onDispose: () => {},
  } as unknown as BbPluginApi;
  registerUsageLimits(bb, async () => Response.json({
    providers: providerIds.map((id) => ({ id, name: id, enabled: true, ...legacy })),
    refreshPolicy: policy,
  }));
  return {
    calls, machines, emails, quotas,
    reset(accountId: string, key: string) {
      return app.request("/api/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Codex-Reset-Id": key },
        body: JSON.stringify({ accountId }),
      });
    },
    async list() {
      const response = await app.request("/api/providers");
      assert.equal(response.status, 200);
      return (await response.json()).providers[0] as Antigravity;
    },
    async refresh(query = "", provider = "agy") {
      const response = await app.request("/api/limits/" + provider + query);
      assert.equal(response.status, 200);
      return response.json() as Promise<Antigravity>;
    },
  };
}

test("объединяет подтверждённые входы по почте и читает квоты с одной машины на аккаунт", async (t) => {
  const api = setup(t);
  const dashboard = await api.refresh();
  assert.deepEqual(dashboard.accounts.map((account) => ({
    email: account.account.email.toLowerCase(),
    machines: account.machines.map((host) => host.name).sort(),
  })), [
    { email: "account@example.test", machines: ["laptop", "server"] },
    { email: "other@example.test", machines: ["desktop"] },
  ]);
  assert.equal(api.calls.length, 2);
  assert.ok(api.calls.includes("desktop"));
});

test("при ошибке читает квоты с другой машины и начинает следующее чтение с неё", async (t) => {
  const api = setup(t, {
    machines: [machine("server"), machine("laptop")],
    quotas: { laptop: 88 },
  });
  const first = await api.refresh();
  assert.equal(first.accounts[0].limits?.[0].windows[0].remainingCount, 88);
  assert.deepEqual(api.calls, ["server", "laptop"]);

  api.quotas.server = 20;
  const second = await api.refresh("?account=" + first.accounts[0].accountId);
  assert.equal(second.accounts[0].limits?.[0].windows[0].remainingCount, 88);
  assert.deepEqual(api.calls, ["server", "laptop", "laptop"]);

  delete api.quotas.laptop;
  delete api.quotas.server;
  const failed = await api.refresh();
  assert.equal(failed.accounts[0].limits?.[0].windows[0].remainingCount, 88);
  assert.equal(failed.accounts[0].updatedAt, second.accounts[0].updatedAt);
  assert.ok(failed.accounts[0].error);
});

test("скрывает офлайн-аккаунт и переносит машину при подтверждённой смене входа", async (t) => {
  const api = setup(t, { machines: [machine("server"), machine("laptop")] });
  await api.refresh();

  api.machines[1].status = "disconnected";
  const oneOffline = await api.refresh();
  assert.deepEqual(oneOffline.accounts[0].machines.map(({ name, status }) => [name, status]), [
    ["server", "active"], ["laptop", "offline"],
  ]);
  assert.ok(oneOffline.accounts[0].machines[1].confirmedAt);

  api.machines[0].status = "disconnected";
  assert.deepEqual((await api.refresh()).accounts, []);

  api.machines[1].status = "connected";
  assert.deepEqual((await api.list()).accounts, []);
  api.emails.laptop = "new@example.test";
  const switched = await api.refresh();
  assert.deepEqual(switched.accounts.map((account) => account.account.email), ["new@example.test"]);

  api.machines[0].status = "connected";
  const both = await api.refresh();
  assert.deepEqual(both.accounts.map((account) => account.account.email), ["account@example.test", "new@example.test"]);
});

test("показывает старый снимок как неподтверждённый и учитывает свежесть после первого опроса", async (t) => {
  const prior = {
    account: { email: "account@example.test" },
    updatedAt: "2026-01-03T11:00:00Z",
    limits: [{ name: "Models", windows: [{ remainingCount: 45 }] }],
  };
  const api = setup(t, { machines: [machine("server")], legacy: prior });
  const first = await api.list();
  assert.equal(first.accounts[0].updatedAt, prior.updatedAt);
  assert.equal(first.accounts[0].machines[0].status, "unverified");
  assert.equal(first.automaticRefreshDue, true);

  const refreshed = await api.refresh("?mode=automatic");
  assert.equal(refreshed.accounts[0].machines[0].status, "active");
  assert.equal((await api.list()).automaticRefreshDue, false);
  await api.refresh("?mode=automatic");
  assert.deepEqual(api.calls, ["server"]);
});

test("Codex и Kimi используют одно правило группировки и сохраняют отдельные снимки", async (t) => {
  const api = setup(t, {
    machines: [machine("server"), machine("laptop")],
    providerIds: ["codex", "kimi"],
  });
  const codex = await api.refresh("", "codex");
  assert.deepEqual(codex.accounts[0].machines.map(({ name }) => name), ["server", "laptop"]);
  assert.equal(codex.accounts[0].limits?.[0].windows[0].remainingCount, 20);

  api.quotas.server = 42;
  const kimi = await api.refresh("", "kimi");
  assert.equal(kimi.accounts[0].limits?.[0].windows[0].remainingCount, 42);
  assert.equal(kimi.accounts[0].account.region, "Международный");
  assert.equal((await api.list()).accounts[0].limits?.[0].windows[0].remainingCount, 20);
  assert.deepEqual(api.calls, ["server", "server"]);
});

test("после неопределённого сброса Codex сохраняет машину и ключ запроса", async (t) => {
  const calls: string[] = [];
  const key = "d9428888-122b-4ae1-b85b-ff0a824110d2";
  const api = setup(t, {
    machines: [machine("server"), machine("laptop"), machine("desktop")],
    providerIds: ["codex"],
    async consume(hostId) {
      calls.push(hostId);
      if (calls.length === 1) throw new Error("Response lost");
      return { outcome: "alreadyRedeemed" };
    },
  });
  const first = await api.refresh("", "codex");
  const [account, other] = first.accounts;
  assert.equal((await api.reset(account.accountId, key)).status, 503);

  delete api.quotas.server;
  const refreshed = await api.refresh("", "codex");
  assert.equal(refreshed.accounts[0].limits?.[0].windows[0].remainingCount, 88);
  assert.equal((await api.reset(other.accountId, key)).status, 409);
  assert.deepEqual(await (await api.reset(account.accountId, key)).json(), { outcome: "alreadyRedeemed" });
  assert.deepEqual(await (await api.reset(account.accountId, key)).json(), { outcome: "alreadyRedeemed" });
  assert.deepEqual(calls, ["server", "server"]);
});

test("не отправляет сброс Codex с другой машины, если прежний источник квот офлайн", async (t) => {
  const api = setup(t, {
    machines: [machine("server"), machine("laptop")],
    providerIds: ["codex"],
    async consume() { assert.fail("Reset must not be sent"); },
  });
  const first = await api.refresh("", "codex");
  api.machines[0].status = "disconnected";
  const response = await api.reset(first.accounts[0].accountId, "d9428888-122b-4ae1-b85b-ff0a824110d2");
  assert.deepEqual(await response.json(), { outcome: "sourceUnavailable" });
});

test("машина без CLI не блокирует автоматический опрос аккаунта на другой машине", async (t) => {
  const api = setup(t, {
    machines: [machine("server"), machine("laptop")],
    providerIds: ["kimi"],
    profiles: { laptop: "cli-missing" },
    policy: { freshnessSeconds: 0, retrySeconds: 0 },
  });
  const result = await api.refresh("?mode=automatic", "kimi");
  assert.equal(result.automaticRefreshDue, true);
  assert.deepEqual(result.machineIssues, []);
  await api.refresh("?mode=automatic", "kimi");
  assert.deepEqual(api.calls, ["server", "server"]);
});

test("скрывает ранее связанную машину без CLI и помечает сбой проверки входа как ошибку", async (t) => {
  const profiles: Record<string, "cli-missing" | "profile-unavailable"> = {};
  const api = setup(t, {
    machines: [machine("server"), machine("laptop")],
    providerIds: ["codex"],
    profiles,
  });
  const first = await api.refresh("", "codex");
  assert.equal(first.accounts[0].machines.length, 2);

  profiles.laptop = "profile-unavailable";
  const failed = await api.refresh("", "codex");
  assert.equal(failed.accounts[0].machines.find(({ id }) => id === "laptop")?.status, "error");
  assert.deepEqual(failed.machineIssues, [{ id: "laptop", name: "laptop", status: "profile-unavailable" }]);

  profiles.laptop = "cli-missing";
  const missing = await api.refresh("", "codex");
  assert.deepEqual(missing.accounts[0].machines.map(({ id }) => id), ["server"]);
  assert.deepEqual(missing.machineIssues, []);

  api.machines[1].status = "disconnected";
  assert.deepEqual((await api.refresh("", "codex")).machineIssues, []);
});
