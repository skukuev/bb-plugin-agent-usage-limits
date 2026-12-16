import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { BbPluginApi, PluginHttpHandler } from "@get-bb/plugin-sdk";
import { registerUsageLimits } from "../server";
import type { AccountCard, Provider, SubscriptionsConfig } from "../../ui/limits-client";

type ProvidersReply = {
  providers: Array<Provider & { accounts?: AccountCard[] }>;
  subscriptions: SubscriptionsConfig;
};

type SentNotification = {
  title: string;
  body?: string;
};

function setup({
  now = new Date(2026, 11, 16, 12, 0, 0),
  providerConfigs = [
    { id: "codex", name: "Codex", enabled: true },
    { id: "kimi", name: "Kimi Code", enabled: true },
    { id: "agy", name: "Antigravity", enabled: true },
  ],
  machines = [{ id: "server", name: "Server", status: "connected", type: "persistent" }],
  emails = { codex: "user@example.test", kimi: "user@example.test", agy: "user@example.test" } as Record<string, string>,
  notifyResult = { ok: true as const, channels: ["web" as const] } as { ok: true; channels: Array<"web" | "desktop" | "mobile"> } | Error,
} = {}) {
  let currentTime = new Date(now.getTime());
  let currentNotifyResult = notifyResult;
  const scheduled: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
  const notifications: SentNotification[] = [];
  const app = new Hono();
  const storage = new Map<string, unknown>();
  const disposers: Array<() => void> = [];

  const bb = {
    http: {
      route: (method: string, path: string, handler: PluginHttpHandler) => app.on(method, path, handler),
      experimental_caller: () => ({ kind: "owner", serverHostId: "server" }),
    },
    sdk: {
      hosts: { list: async () => machines, get: async () => machines[0] },
      plugins: {
        callRpc: async (args: { pluginId: string; method: string; input: SentNotification }) => {
          assert.equal(args.pluginId, "push-notifications");
          assert.equal(args.method, "notifications.send");
          notifications.push(args.input);
          if (currentNotifyResult instanceof Error) throw currentNotifyResult;
          return currentNotifyResult;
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
    hosts: {
      experimental_client: () => ({
        call: async (method: string, input: { provider: string }) => {
          if (method === "profile") {
            const email = emails[input.provider];
            return email ? { status: "signed-in", email } : { status: "signed-out" };
          }
          return { status: "ok", plan: "Plus", limits: [] };
        },
      }),
    },
    onDispose: (fn: () => void) => { disposers.push(fn); },
  } as unknown as BbPluginApi;

  registerUsageLimits(
    bb,
    async () => Response.json({
      providers: providerConfigs.map((p) => ({ ...p })),
      refreshPolicy: { freshnessSeconds: 120, retrySeconds: 0 },
    }),
    {
      now: () => new Date(currentTime.getTime()),
      schedule: (fn, ms) => {
        const entry = { fn, ms, cancelled: false };
        scheduled.push(entry);
        return () => { entry.cancelled = true; };
      },
    },
  );

  return {
    app,
    machines,
    providerConfigs,
    notifications,
    scheduled,
    setNow(next: Date) { currentTime = new Date(next.getTime()); },
    setNotifyResult(next: typeof currentNotifyResult) { currentNotifyResult = next; },
    dispose() { disposers.forEach((fn) => fn()); },
    async refresh(provider = "codex") {
      const response = await app.request(`/api/limits/${provider}`);
      assert.equal(response.status, 200);
      return response.json() as Promise<Provider & { accounts: AccountCard[] }>;
    },
    async providers() {
      const response = await app.request("/api/providers");
      assert.equal(response.status, 200);
      return response.json() as Promise<ProvidersReply>;
    },
    async saveSubscription(body: Record<string, unknown>, headers: Record<string, string> = {}) {
      return app.request("/api/subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    },
    async saveReminderSettings(body: Record<string, unknown>, headers: Record<string, string> = {}) {
      return app.request("/api/subscription-reminders", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      });
    },
  };
}

test("сохраняет, возвращает в карточке и очищает дату подписки по связке провайдер + почта", async () => {
  const api = setup({ now: new Date(2026, 11, 16, 12, 0, 0) });
  try {
    const codex = await api.refresh("codex");
    const account = codex.accounts[0];
    assert.equal(account.subscription, undefined);

    const initial = await api.providers();
    assert.equal(initial.subscriptions.remindDaysBefore, 3);
    assert.equal(initial.subscriptions.reminderTime, "20:00");
    assert.equal(initial.subscriptions.usesDefaultRemindDaysBefore, true);
    assert.equal(initial.subscriptions.usesDefaultReminderTime, true);
    assert.ok(initial.subscriptions.serverTimeZone.length > 0);

    const custom = await api.saveReminderSettings({ remindDaysBefore: 3, reminderTime: "20:00" });
    assert.equal(custom.status, 200);
    const configured = (await api.providers()).subscriptions;
    assert.equal(configured.usesDefaultRemindDaysBefore, false);
    assert.equal(configured.usesDefaultReminderTime, false);

    const reset = await api.saveReminderSettings({ remindDaysBefore: null, reminderTime: null });
    assert.equal(reset.status, 200);
    assert.deepEqual(await reset.json(), { remindDaysBefore: 3, reminderTime: "20:00" });
    const restored = (await api.providers()).subscriptions;
    assert.equal(restored.usesDefaultRemindDaysBefore, true);
    assert.equal(restored.usesDefaultReminderTime, true);
    assert.deepEqual(initial.subscriptions.accounts, [
      { providerId: "codex", accountId: account.accountId, email: "user@example.test" },
    ]);

    const saved = await api.saveSubscription({
      providerId: "codex",
      accountId: account.accountId,
      email: "user@example.test",
      cycle: "monthly",
      date: "2026-12-20",
    });
    assert.equal(saved.status, 200);
    const afterSave = await api.providers();
    const codexAfter = afterSave.providers.find((p) => p.id === "codex")!;
    assert.deepEqual(codexAfter.accounts?.[0].subscription, {
      cycle: "monthly",
      activeUntil: "2026-12-20",
      remainingDays: 4,
    });
    assert.deepEqual(afterSave.subscriptions.accounts, [
      {
        providerId: "codex",
        accountId: account.accountId,
        email: "user@example.test",
        cycle: "monthly",
        activeUntil: "2026-12-20",
      },
    ]);

    const cleared = await api.saveSubscription({
      providerId: "codex",
      accountId: account.accountId,
      date: null,
    });
    assert.equal(cleared.status, 200);
    const afterClear = await api.providers();
    assert.equal(afterClear.providers.find((p) => p.id === "codex")?.accounts?.[0].subscription, undefined);
    assert.deepEqual(afterClear.subscriptions.accounts, [
      { providerId: "codex", accountId: account.accountId, email: "user@example.test" },
    ]);
  } finally {
    api.dispose();
  }
});

test("сдвигает дату из прошлого, сохраняет якорный день, перекатывает на следующий день после истечения и не пересчитывает при смене периода", async () => {
  const api = setup({ now: new Date(2026, 1, 15, 12, 0, 0) }); // 2026-02-15
  try {
    const codex = await api.refresh("codex");
    const kimi = await api.refresh("kimi");
    const codexId = codex.accounts[0].accountId;
    const kimiId = kimi.accounts[0].accountId;

    // Выбрана прошедшая дата 31 января с monthly → сдвиг до 28 февраля (якорный день 31)
    const jan31 = await api.saveSubscription({
      providerId: "codex",
      accountId: codexId,
      email: "user@example.test",
      cycle: "monthly",
      date: "2026-01-31",
    });
    assert.deepEqual(await jan31.json(), {
      subscription: { cycle: "monthly", activeUntil: "2026-02-28" },
    });

    // В сам день окончания (2026-02-28) переката ещё нет
    api.setNow(new Date(2026, 1, 28, 23, 30, 0));
    let state = await api.providers();
    assert.equal(state.providers.find((p) => p.id === "codex")?.accounts?.[0].subscription?.activeUntil, "2026-02-28");

    // На следующий день (2026-03-01) перекатывается с возвратом к якорному дню 31 → 2026-03-31
    api.setNow(new Date(2026, 2, 1, 0, 5, 0));
    state = await api.providers();
    assert.equal(state.providers.find((p) => p.id === "codex")?.accounts?.[0].subscription?.activeUntil, "2026-03-31");

    // Через месяц (2026-04-01) → 2026-04-30, затем (2026-05-01) → 2026-05-31
    api.setNow(new Date(2026, 3, 1, 10, 0, 0));
    state = await api.providers();
    assert.equal(state.providers.find((p) => p.id === "codex")?.accounts?.[0].subscription?.activeUntil, "2026-04-30");
    api.setNow(new Date(2026, 4, 1, 10, 0, 0));
    state = await api.providers();
    assert.equal(state.providers.find((p) => p.id === "codex")?.accounts?.[0].subscription?.activeUntil, "2026-05-31");

    // Смена периода monthly -> yearly для не протухшей даты не пересчитывает activeUntil
    const switched = await api.saveSubscription({
      providerId: "codex",
      accountId: codexId,
      email: "user@example.test",
      cycle: "yearly",
    });
    assert.equal(switched.status, 200);
    assert.deepEqual(await switched.json(), {
      subscription: { cycle: "yearly", activeUntil: "2026-05-31" },
    });

    // Годовая дата из високосного 2024-02-29 при выборе в 2026-05-01 сдвигается до 2027-02-28, а в 2027-03-01 → 2028-02-29
    const leap = await api.saveSubscription({
      providerId: "kimi",
      accountId: kimiId,
      email: "user@example.test",
      cycle: "yearly",
      date: "2024-02-29",
    });
    assert.deepEqual(await leap.json(), {
      subscription: { cycle: "yearly", activeUntil: "2027-02-28" },
    });
    api.setNow(new Date(2027, 2, 1, 9, 0, 0));
    state = await api.providers();
    assert.equal(state.providers.find((p) => p.id === "kimi")?.accounts?.[0].subscription?.activeUntil, "2028-02-29");
  } finally {
    api.dispose();
  }
});

test("сохраняет разовую дату до и после истечения и напоминает только до истечения", async (t) => {
  const api = setup({ now: new Date(2026, 11, 17, 10) });
  t.after(() => api.dispose());
  const codex = await api.refresh("codex");
  const account = { providerId: "codex", accountId: codex.accounts[0].accountId, email: "user@example.test" };
  const entry = { ...account, cycle: "one-time", date: "2026-12-19" };
  const saved = await api.saveSubscription(entry);
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), { subscription: { cycle: "one-time", activeUntil: entry.date } });

  api.setNow(new Date(2026, 11, 17, 20, 1));
  assert.equal((await api.saveReminderSettings({})).status, 200);
  assert.equal(api.notifications.length, 1);

  api.setNow(new Date(2027, 0, 16, 20, 1));
  assert.equal((await api.saveReminderSettings({})).status, 200);
  assert.equal(api.notifications.length, 1);
  const loaded = await api.providers();
  assert.equal(loaded.providers.find((provider) => provider.id === "codex")?.accounts?.[0].subscription?.remainingDays, 0);
  assert.equal(loaded.subscriptions.accounts.find((row) => row.accountId === account.accountId)?.activeUntil, entry.date);

  const past = await api.saveSubscription({ ...entry, date: "2026-12-18" });
  assert.deepEqual(await past.json(), { subscription: { cycle: "one-time", activeUntil: "2026-12-18" } });
  const recurring = await api.saveSubscription({ ...account, cycle: "monthly" });
  assert.deepEqual(await recurring.json(), { subscription: { cycle: "monthly", activeUntil: "2027-01-18" } });
});

test("объединяет несколько подписок в одно английское пуш-уведомление в заданное время и не дублирует после доставки", async () => {
  const api = setup({ now: new Date(2026, 11, 17, 10, 0, 0) }); // 2026-12-17 10:00
  try {
    const codex = await api.refresh("codex");
    const kimi = await api.refresh("kimi");
    await api.saveSubscription({
      providerId: "codex",
      accountId: codex.accounts[0].accountId,
      email: "user@example.test",
      cycle: "monthly",
      date: "2026-12-20", // 3 дня до окончания
    });
    await api.saveSubscription({
      providerId: "kimi",
      accountId: kimi.accounts[0].accountId,
      email: "user@example.test",
      cycle: "yearly",
      date: "2026-12-19", // 2 дня до окончания
    });

    // Меняем время запуска на 21:30 и порог на 3 дня
    const settings = await api.saveReminderSettings({ remindDaysBefore: 3, reminderTime: "21:30" });
    assert.equal(settings.status, 200);
    assert.deepEqual(await settings.json(), { remindDaysBefore: 3, reminderTime: "21:30" });

    // До 21:30 уведомлений ещё нет, следующий таймер поставлен на 21:30 (11.5 часов)
    assert.equal(api.notifications.length, 0);
    const activeTimer = [...api.scheduled].reverse().find((entry) => !entry.cancelled);
    assert.ok(activeTimer);
    assert.equal(activeTimer.ms, (11 * 60 + 30) * 60 * 1000);

    // Если в 21:30 push-notifications вернул пустой список каналов — пометка не ставится
    api.setNow(new Date(2026, 11, 17, 21, 30, 0));
    api.setNotifyResult({ ok: true, channels: [] });
    activeTimer.fn();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(api.notifications.length, 1);

    // На следующий день (18 декабря 21:30) каналы доступны — уходит одно общее уведомление на английском
    api.setNow(new Date(2026, 11, 18, 21, 30, 0));
    api.setNotifyResult({ ok: true, channels: ["mobile"] });
    const nextTimer = [...api.scheduled].reverse().find((entry) => !entry.cancelled);
    assert.ok(nextTimer);
    nextTimer.fn();
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(api.notifications.length, 2);
    const sent = api.notifications[1];
    assert.ok(sent.title.length <= 80);
    assert.ok((sent.body ?? "").length <= 180);
    assert.match(sent.title, /Subscription/i);
    assert.match(sent.body ?? "", /Codex/);
    assert.match(sent.body ?? "", /Kimi Code/);
    assert.match(sent.body ?? "", /user@example\.test/);

    // 19 декабря в 21:30 повторный пуш за те же даты не отправляется
    api.setNow(new Date(2026, 11, 19, 21, 30, 0));
    const thirdTimer = [...api.scheduled].reverse().find((entry) => !entry.cancelled);
    assert.ok(thirdTimer);
    thirdTimer.fn();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(api.notifications.length, 2);
  } finally {
    api.dispose();
  }
});

test("догоняет пропущенное время после сна, не шлёт для выключенного провайдера, но шлёт для офлайн-машины и уважает 0 дней", async () => {
  // Общий KV имитирует перезапуск сервера BB после сна через 20:00
  const sharedKv = new Map<string, unknown>();
  const makeInstance = (now: Date, providerConfigs: Array<{ id: string; name: string; enabled: boolean }>, online: boolean) => {
    const notifications: SentNotification[] = [];
    const app = new Hono();
    const disposers: Array<() => void> = [];
    const machines = [{ id: "server", name: "Server", status: online ? "connected" : "disconnected", type: "persistent" }];
    const bb = {
      http: {
        route: (method: string, path: string, handler: PluginHttpHandler) => app.on(method, path, handler),
        experimental_caller: () => ({ kind: "owner", serverHostId: "server" }),
      },
      sdk: {
        hosts: { list: async () => machines, get: async () => machines[0] },
        plugins: {
          callRpc: async (args: { input: SentNotification }) => {
            notifications.push(args.input);
            return { ok: true as const, channels: ["desktop" as const] };
          },
        },
      },
      storage: {
        kv: {
          get: async (key: string) => {
            const value = sharedKv.get(key);
            return value === undefined ? undefined : structuredClone(value);
          },
          set: async (key: string, value: unknown) => {
            sharedKv.set(key, structuredClone(value));
          },
        },
      },
      hosts: {
        experimental_client: () => ({
          call: async (method: string) => method === "profile"
            ? { status: "signed-in", email: "user@example.test" }
            : { status: "ok", plan: "Plus", limits: [] },
        }),
      },
      onDispose: (fn: () => void) => { disposers.push(fn); },
    } as unknown as BbPluginApi;

    registerUsageLimits(
      bb,
      async () => Response.json({
        providers: providerConfigs.map((p) => ({ ...p })),
        refreshPolicy: { freshnessSeconds: 120, retrySeconds: 0 },
      }),
      {
        now: () => new Date(now.getTime()),
        schedule: () => () => {},
      },
    );

    return {
      app,
      notifications,
      dispose: () => disposers.forEach((fn) => fn()),
    };
  };

  // День 1 (17 дек 10:00): сохраняем подписки для Codex (выключим) и Antigravity (машина уйдёт офлайн)
  const first = makeInstance(new Date(2026, 11, 17, 10, 0, 0), [
    { id: "codex", name: "Codex", enabled: false },
    { id: "agy", name: "Antigravity", enabled: true },
  ], true);
  try {
    const agyRes = await first.app.request("/api/limits/agy");
    const agyId = (await agyRes.json() as { accounts: AccountCard[] }).accounts[0].accountId;
    const codexRes = await first.app.request("/api/subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        providerId: "codex",
        accountId: agyId,
        email: "user@example.test",
        cycle: "monthly",
        date: "2026-12-19",
      }),
    });
    assert.equal(codexRes.status, 200);
    await first.app.request("/api/subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        providerId: "agy",
        accountId: agyId,
        email: "user@example.test",
        cycle: "monthly",
        date: "2026-12-19",
      }),
    });
    // Cross-site запрос отклоняется
    const crossSite = await first.app.request("/api/subscription-reminders", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "cross-site" },
      body: JSON.stringify({ remindDaysBefore: 0 }),
    });
    assert.equal(crossSite.status, 403);
    assert.equal(first.notifications.length, 0);
  } finally {
    first.dispose();
  }

  // Ноутбук проспал 20:00 17 декабря и перезапустился 18 декабря в 09:00 с офлайн-машиной
  const second = makeInstance(new Date(2026, 11, 18, 9, 0, 0), [
    { id: "codex", name: "Codex", enabled: false },
    { id: "agy", name: "Antigravity", enabled: true },
  ], false);
  try {
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(second.notifications.length, 1);
    assert.match(second.notifications[0].body ?? "", /Antigravity/);
    assert.doesNotMatch(second.notifications[0].body ?? "", /Codex/);

    // Офлайн-аккаунты всё равно присутствуют в списке подписок настроек, а дата выключенного Codex сохранена
    const reply = await (await second.app.request("/api/providers")).json() as ProvidersReply;
    assert.equal(reply.subscriptions.accounts.length, 2);

    // Выключение напоминаний через 0 дней: при новой дате уведомление не уходит
    await second.app.request("/api/subscription-reminders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ remindDaysBefore: 0, reminderTime: "08:00" }),
    });
    await second.app.request("/api/subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        providerId: "agy",
        accountId: reply.subscriptions.accounts.find((a) => a.providerId === "agy")!.accountId,
        email: "user@example.test",
        cycle: "monthly",
        date: "2026-12-20",
      }),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(second.notifications.length, 1);
  } finally {
    second.dispose();
  }
});
