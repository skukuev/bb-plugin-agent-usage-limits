import assert from "node:assert/strict";
import { access, chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Hono } from "hono";
import type { BbPluginApi, PluginHttpHandler } from "@get-bb/plugin-sdk";
import { registerUsageLimits } from "../../src/server/index";

function createTestServer({
  storage = new Map<string, unknown>(),
  legacySettingsPath,
  onProfile,
}: {
  storage?: Map<string, unknown>;
  legacySettingsPath?: string;
  onProfile?: (signal?: AbortSignal) => Promise<{ status: "signed-in"; email: string } | { status: "signed-out" }>;
} = {}) {
  const app = new Hono();
  const disposers: Array<() => void> = [];
  const machines = [{ id: "server", name: "Server", status: "connected", type: "persistent" }];
  const bb = {
    http: { route: (method: string, path: string, handler: PluginHttpHandler) => app.on(method, path, handler) },
    sdk: {
      hosts: { list: async () => machines, get: async () => machines[0] },
      providers: {
        catalog: async () => [
          {
            id: "claude-code",
            displayName: "Claude Code",
            enabled: false,
            pluginEnabled: false,
            available: false,
            logoUrl: "/api/v1/plugins/provider-claude-code/assets/icon?h=test",
          },
        ],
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
    hosts: {
      experimental_client: () => ({
        call: async (method: string, _input: unknown, opts?: { signal?: AbortSignal }) => {
          if (method === "profile") {
            return onProfile ? onProfile(opts?.signal) : { status: "signed-in", email: "user@example.test" };
          }
          return { status: "ok", plan: "Plus", limits: [] };
        },
      }),
    },
    onDispose: (fn: () => void) => { disposers.push(fn); },
  } as unknown as BbPluginApi;

  registerUsageLimits(bb, {
    legacySettingsPath,
    subscriptions: { schedule: () => () => {} },
  });

  return {
    app,
    storage,
    dispose: () => disposers.forEach((fn) => fn()),
    async getProviders() {
      const res = await app.request("/api/providers");
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("Cache-Control"), "no-store");
      assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
      return res.json();
    },
    post(path: string, body: unknown, headers: Record<string, string> = {}) {
      return app.request(path, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    },
  };
}

test("хранит дефолтные настройки, валидирует изменения и сохраняет их между перезапусками", async () => {
  const storage = new Map<string, unknown>();
  const first = createTestServer({ storage });
  try {
    const initial = await first.getProviders();
    assert.deepEqual(initial.refreshDefaults, { freshnessSeconds: 120, retrySeconds: 0 });
    assert.deepEqual(initial.refreshOverrides, { freshnessSeconds: null, retrySeconds: null });
    assert.deepEqual(initial.refreshPolicy, { freshnessSeconds: 120, retrySeconds: 0 });
    assert.equal(initial.dashboardLanguage, "en");
    assert.deepEqual(initial.providerOrder, { sync: true, ids: [] });
    assert.deepEqual(initial.providers.map((p: { id: string; enabled: boolean }) => [p.id, p.enabled]), [
      ["codex", true], ["kimi", true], ["agy", true], ["claude-code", true], ["acp-opencode", true],
    ]);
    assert.deepEqual(initial.catalog, [
      { id: "claude-code", displayName: "Claude Code", logoUrl: "/api/v1/plugins/provider-claude-code/assets/icon?h=test" },
    ]);
    assert.equal(initial.providers.find((p: { id: string; noSubs?: boolean }) => p.id === "claude-code")?.noSubs, true);
    assert.equal(initial.providers.find((p: { id: string; noSubs?: boolean }) => p.id === "acp-opencode")?.noSubs, true);
    assert.equal(initial.providers.find((p: { id: string; noSubs?: boolean }) => p.id === "codex")?.noSubs, false);

    // Refresh policy updates & clearing back to default
    assert.equal((await first.post("/api/refresh-policy", { retrySeconds: -1 })).status, 400);
    assert.equal((await first.post("/api/refresh-policy", {})).status, 400);
    const updated = await (await first.post("/api/refresh-policy", { freshnessSeconds: 30 })).json();
    assert.deepEqual(updated.refreshPolicy, { freshnessSeconds: 30, retrySeconds: 0 });
    assert.deepEqual(updated.refreshOverrides, { freshnessSeconds: 30, retrySeconds: null });

    await first.post("/api/refresh-policy", { retrySeconds: 8 });
    const cleared = await (await first.post("/api/refresh-policy", { freshnessSeconds: null })).json();
    assert.deepEqual(cleared.refreshPolicy, { freshnessSeconds: 120, retrySeconds: 8 });
    assert.deepEqual(cleared.refreshOverrides, { freshnessSeconds: null, retrySeconds: 8 });

    const explicitZero = await (await first.post("/api/refresh-policy", { freshnessSeconds: 0 })).json();
    assert.equal(explicitZero.refreshPolicy.freshnessSeconds, 0);

    // Language updates
    for (const language of ["zh-Hans", "ja", "es", "fr", "de", "ru"]) {
      const res = await first.post("/api/dashboard-language", { dashboardLanguage: language });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { dashboardLanguage: language });
    }
    assert.equal((await first.post("/api/dashboard-language", { dashboardLanguage: "zz" })).status, 400);

    // Provider order updates
    for (const sync of [false, true]) {
      const order = { sync, ids: ["agy", "codex", "kimi"] };
      const res = await first.post("/api/provider-order", order);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), order);
    }
    assert.equal((await first.post("/api/provider-order", { sync: false, ids: ["agy", "agy"] })).status, 400);
    assert.equal((await first.post("/api/provider-order", { sync: false, ids: ["unknown"] })).status, 400);

    // Provider toggle & Sec-Fetch-Site
    assert.equal((await first.post("/api/providers", { id: "codex", enabled: false }, { "Sec-Fetch-Site": "cross-site" })).status, 403);
    assert.equal((await first.post("/api/providers", { id: "unknown", enabled: false })).status, 400);
    const toggled = await (await first.post("/api/providers", { id: "agy", enabled: false })).json();
    assert.deepEqual(toggled, { providers: { codex: true, kimi: true, agy: false, "claude-code": true, "acp-opencode": true } });
  } finally {
    first.dispose();
  }

  const second = createTestServer({ storage });
  try {
    const restored = await second.getProviders();
    assert.equal(restored.dashboardLanguage, "ru");
    assert.deepEqual(restored.refreshOverrides, { freshnessSeconds: 0, retrySeconds: 8 });
    assert.deepEqual(restored.providerOrder, { sync: true, ids: ["agy", "codex", "kimi"] });
    assert.equal(restored.providers.find((p: { id: string }) => p.id === "agy").enabled, false);
  } finally {
    second.dispose();
  }
});

test("выполняет одноразовую миграцию из provider-settings.json и удаляет исходный файл", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "limits-settings-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const legacyPath = join(dir, "provider-settings.json");
  await writeFile(legacyPath, JSON.stringify({
    codex: false,
    kimi: true,
    refreshPolicy: { freshnessSeconds: 45, retrySeconds: 10 },
    dashboardLanguage: "ru",
    providerOrder: { sync: false, ids: ["kimi", "agy", "codex"] },
  }));

  const server = createTestServer({ legacySettingsPath: legacyPath });
  t.after(() => server.dispose());

  const snapshot = await server.getProviders();
  assert.equal(snapshot.dashboardLanguage, "ru");
  assert.deepEqual(snapshot.refreshPolicy, { freshnessSeconds: 45, retrySeconds: 10 });
  assert.deepEqual(snapshot.providerOrder, { sync: false, ids: ["kimi", "agy", "codex"] });
  assert.equal(snapshot.providers.find((p: { id: string }) => p.id === "codex").enabled, false);
  assert.equal(snapshot.providers.find((p: { id: string }) => p.id === "kimi").enabled, true);

  // Исходный файл удалён после успешного сохранения в KV
  await assert.rejects(() => access(legacyPath));
});

test("устойчиво обрабатывает битый provider-settings.json и read-only каталог при миграции", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "limits-corrupt-"));
  t.after(async () => {
    await chmod(dir, 0o700).catch(() => {});
    await rm(dir, { recursive: true, force: true });
  });
  const corruptPath = join(dir, "provider-settings.json");
  await writeFile(corruptPath, "{not valid json");

  const corruptServer = createTestServer({ legacySettingsPath: corruptPath });
  t.after(() => corruptServer.dispose());
  const defaults = await corruptServer.getProviders();
  assert.equal(defaults.dashboardLanguage, "en");
  assert.deepEqual(defaults.refreshPolicy, { freshnessSeconds: 120, retrySeconds: 0 });

  // Read-only каталог: миграция в KV проходит, ошибка unlink не ломает запуск
  const roDir = await mkdtemp(join(tmpdir(), "limits-ro-"));
  t.after(async () => {
    await chmod(roDir, 0o700).catch(() => {});
    await rm(roDir, { recursive: true, force: true });
  });
  const roPath = join(roDir, "provider-settings.json");
  await writeFile(roPath, JSON.stringify({ dashboardLanguage: "de", agy: false }));
  await chmod(roDir, 0o500);

  const roServer = createTestServer({ legacySettingsPath: roPath });
  t.after(() => roServer.dispose());
  const migrated = await roServer.getProviders();
  assert.equal(migrated.dashboardLanguage, "de");
  assert.equal(migrated.providers.find((p: { id: string }) => p.id === "agy").enabled, false);
});

test("отключение провайдера отменяет активный опрос", async () => {
  let aborted = false;
  let started!: () => void;
  const startedPromise = new Promise<void>((resolve) => { started = resolve; });
  const server = createTestServer({
    onProfile: (signal) => new Promise((resolve) => {
      started();
      signal?.addEventListener("abort", () => {
        aborted = true;
        resolve({ status: "signed-out" });
      }, { once: true });
    }),
  });
  try {
    const inFlight = server.app.request("/api/limits/codex");
    await startedPromise;
    const toggleRes = await server.post("/api/providers", { id: "codex", enabled: false });
    assert.equal(toggleRes.status, 200);
    await inFlight;
    assert.equal(aborted, true);
  } finally {
    server.dispose();
  }
});
