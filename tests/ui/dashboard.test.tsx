import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { JSDOM } from "jsdom";
import * as React from "react";
import type { Provider } from "../../src/shared/types";
import { Dashboard } from "../../src/ui/dashboard/dashboard";

type Reply = (init?: RequestInit) => Response | Promise<Response>;
type Routes = Record<string, Reply[]>;

function setup(t: TestContext, routes: Routes) {
  const { window } = new JSDOM("", { url: "http://bb.test" });
  const host = globalThis as typeof globalThis & { __bbPluginRuntime?: unknown };
  const globals = {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    Element: window.Element,
    HTMLInputElement: window.HTMLInputElement,
    Node: window.Node,
    NodeFilter: window.NodeFilter,
    MutationObserver: window.MutationObserver,
    CustomEvent: window.CustomEvent,
    getComputedStyle: window.getComputedStyle.bind(window),
    __bbPluginRuntime: {
      react: React,
      pluginSdkApp: { experimental_ProviderIcon: () => <span aria-hidden="true" /> },
    },
  };
  const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(host, key)] as const);
  Object.assign(host, globals);

  const unexpected: string[] = [];
  t.mock.method(host, "fetch", async (input: string, init?: RequestInit) => {
    const prefix = "/api/v1/plugins/agent-usage-limits/http/api/";
    const route = `${init?.method ?? "GET"} ${input.startsWith(prefix) ? input.slice(prefix.length) : input}`;
    const reply = routes[route]?.shift();
    if (reply) return reply(init);
    unexpected.push(route);
    throw new Error(`Неожиданный запрос: ${route}`);
  });

  t.after(() => {
    cleanup();
    window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(host, key, descriptor);
      else Reflect.deleteProperty(host, key);
    }
    assert.deepEqual(unexpected, []);
    assert.deepEqual(Object.keys(routes).filter((route) => routes[route].length > 0), []);
  });

  return window;
}

function provider(id: string, name: string, fields: Partial<Provider> = {}): Provider {
  return { id, name, enabled: true, ...fields };
}

function snapshot(email: string, region?: string): Partial<Provider> {
  return { account: { email, plan: "Plus", region }, updatedAt: "2026-12-12T10:00:00Z" };
}

function listing(...providers: Provider[]): Reply {
  return () => Response.json({
    providers,
    dashboardLanguage: "ru",
    refreshDefaults: { freshnessSeconds: 120, retrySeconds: 0 },
    refreshOverrides: { freshnessSeconds: null, retrySeconds: null },
  });
}

function pendingResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((complete) => { resolve = complete; });
  return { promise, resolve };
}

function dashboard() {
  return render(<Dashboard directory={[]} openSettings={() => {}} />);
}

test("окна показывают оставшееся до сброса время рядом с остатком лимита", async (t) => {
  const now = Date.parse("2026-12-12T10:00:00Z");
  t.mock.method(Date, "now", () => now);
  const resetAfter = (minutes: number) => now + minutes * 60_000;
  setup(t, {
    "GET providers": [listing(provider("codex", "Codex", {
      ...snapshot("codex@example.test"),
      limits: [{ name: "Лимиты", windows: [
        { remainingPercent: 56, resetsAt: resetAfter(7 * 1440 + 5 * 60 + 4) / 1000 },
        { remainingCount: 56, resetsAt: new Date(resetAfter(6 * 60 + 44)).toISOString() },
        { remainingPercent: 56, resetsAt: resetAfter(38) / 1000 },
        { resetsAt: resetAfter(1440) / 1000 },
        { resetsAt: resetAfter(60) / 1000 },
        { resetsAt: now / 1000 - 60 },
        { resetsAt: "invalid" },
        {},
      ] }],
    }))],
  });

  const view = dashboard();
  await view.findByText("Лимиты");
  assert.ok(view.getByText("Осталось 56 % · 7 дн 5 ч"));
  assert.ok(view.getByText("Осталось 56 запр. · 6 ч 44 мин"));
  assert.ok(view.getByText("Осталось 56 % · 38 мин"));
  assert.ok(view.getByText("Осталось Неизвестно · 1 дн 0 ч"));
  assert.ok(view.getByText("Осталось Неизвестно · 1 ч 0 мин"));
  assert.ok(view.getByText("Осталось Неизвестно · 0 мин"));
  assert.equal(view.getAllByText(/^Сброс · [0-9]/).length, 6);
  assert.equal(view.queryByText(/^Сброс · .+ · /), null);
  assert.equal(view.getAllByText("Сброс · Неизвестно").length, 2);
});

test("сортирует окна по длительности в пределах каждой группы", async (t) => {
  setup(t, {
    "GET providers": [listing(provider("agy", "Antigravity", {
      ...snapshot("agy@example.test"),
      limits: [
        { name: "Claude and GPT models", windows: [
          { remainingCount: 1 },
          { durationMins: 10080, remainingCount: 2 },
          { label: "5 ч", remainingCount: 3 },
          { durationMins: 300, remainingCount: 4 },
          { label: "Неизвестно", remainingCount: 5 },
        ] },
        { name: "Gemini Models", windows: [
          { label: "1 мес", remainingCount: 6 },
          { label: "1 нед", remainingCount: 7 },
        ] },
      ],
    }))],
  });

  const view = dashboard();
  const first = await view.findByRole("heading", { name: "Claude and GPT models" });
  const second = view.getByRole("heading", { name: "Gemini Models" });
  assert.deepEqual(view.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent),
    ["Claude and GPT models", "Gemini Models"]);
  const order = (heading: HTMLElement) => within(heading.parentElement!).getAllByRole("listitem")
    .map((item) => Number(/Осталось (\d+)/.exec(item.textContent ?? "")?.[1]));
  assert.deepEqual(order(first), [3, 4, 2, 1, 5]);
  assert.deepEqual(order(second), [7, 6]);
});

test("при первом открытии карточки обновляются независимо", async (t) => {
  const codex = provider("codex", "Codex", { automaticRefreshDue: true });
  const kimi = provider("kimi", "Kimi Code", { automaticRefreshDue: true });
  const pending = pendingResponse();
  setup(t, {
    "GET providers": [listing(codex, kimi)],
    "GET limits/codex?mode=automatic": [() => pending.promise],
    "GET limits/kimi?mode=automatic": [() => Response.json({ ...kimi, error: "Kimi недоступен" })],
  });

  const view = dashboard();
  assert.ok(view.getByText("Loading providers"));
  assert.equal((await view.findByRole("alert")).textContent, "Kimi недоступен");
  const codexCard = view.getByRole("heading", { name: "Codex" }).closest("article")!;
  assert.equal(within(codexCard).getByRole("status").textContent, "Обновление");
  assert.ok(view.getByRole("button", { name: "Обновить лимиты Kimi Code" }));

  pending.resolve(Response.json({ ...codex, ...snapshot("codex@example.test") }));
  assert.ok(await view.findByText("codex@example.test"));
  assert.ok(view.getByRole("button", { name: "Обновить лимиты Codex" }));
  assert.ok(view.getByText("Kimi недоступен"));
});

test("ручное обновление сохраняет снимок при ошибке и восстанавливает карточку", async (t) => {
  const codex = provider("codex", "Codex", snapshot("before@example.test"));
  const kimi = provider("kimi", "Kimi Code", snapshot("kimi@example.test"));
  const pending = pendingResponse();
  setup(t, {
    "GET providers": [listing(codex, kimi)],
    "GET limits/codex": [
      () => pending.promise,
      () => Response.json({
        ...codex, ...snapshot("after@example.test"), updatedAt: "2026-12-12T11:00:00Z",
      }),
    ],
  });

  const view = dashboard();
  const refresh = () => fireEvent.click(view.getByRole("button", { name: "Обновить лимиты Codex" }));
  await view.findByText("before@example.test");
  const card = within(view.getByRole("heading", { name: "Codex" }).closest("article")!);
  const updatedAt = () => card.getByText("Обновлено").nextElementSibling?.textContent;
  const previous = updatedAt();

  refresh();
  assert.ok(card.getByText("before@example.test"));
  assert.equal(card.getByRole("status").textContent, "Обновление");
  pending.resolve(Response.json({ error: "Опрос не удался" }, { status: 503 }));
  assert.ok(await card.findByText("Опрос не удался"));
  assert.ok(card.getByText("before@example.test"));
  assert.equal(updatedAt(), previous);

  refresh();
  assert.ok(await card.findByText("after@example.test"));
  assert.equal(card.queryByRole("alert"), null);
  assert.notEqual(updatedAt(), previous);
  assert.ok(view.getByText("kimi@example.test"));
});

test("после смены аккаунта Kimi карточка обновляет региональную ссылку", async (t) => {
  const kimi = provider("kimi", "Kimi Code", snapshot("old@example.test", "Международный"));
  setup(t, {
    "GET providers": [listing(kimi)],
    "GET limits/kimi": [() => Response.json({ ...kimi, ...snapshot("new@example.test", "other-region") })],
  });

  const view = dashboard();
  const link = () => view.getByRole("link", { name: "Kimi Code" }).getAttribute("href");
  await view.findByText("old@example.test");
  assert.equal(link(), "https://www.kimi.ai/settings/subscription");

  fireEvent.click(view.getByRole("button", { name: "Обновить лимиты Kimi Code" }));
  await view.findByText("new@example.test");
  assert.equal(view.queryByText("old@example.test"), null);
  assert.equal(link(), "https://www.kimi.com/membership/subscription?tab=quota");
});

test("сброс Codex требует подтверждения и перечитывает квоту", async (t) => {
  const codex = provider("codex", "Codex", {
    ...snapshot("codex@example.test"),
    limits: [{ name: "Codex", windows: [{ remainingPercent: 10 }] }],
    resets: { availableCount: 1, credits: [] },
  });
  const pending = pendingResponse();
  let resetsSent = 0;
  const window = setup(t, {
    "GET providers": [listing(codex)],
    "POST reset": [(init) => {
      resetsSent += 1;
      assert.ok(new Headers(init?.headers).get("X-Codex-Reset-Id"));
      return pending.promise;
    }],
    "GET limits/codex": [() => Response.json({
      ...codex,
      limits: [{ name: "Codex", windows: [{ remainingPercent: 100 }] }],
      resets: { availableCount: 0, credits: [] },
    })],
  });
  const confirmations = [false, true];
  t.mock.method(window, "confirm", () => confirmations.shift());

  const view = dashboard();
  fireEvent.click(await view.findByRole("button", { name: "Сбросить" }));
  assert.equal(resetsSent, 0);
  assert.ok(view.getByText("Доступно сбросов: 1"));
  assert.ok(view.getByText("Осталось 10 %"));

  fireEvent.click(view.getByRole("button", { name: "Сбросить" }));
  const disabled = view.getByRole("button", { name: "Выполняется сброс" });
  assert.ok(disabled.hasAttribute("disabled"));
  fireEvent.click(disabled);
  assert.equal(resetsSent, 1);

  pending.resolve(Response.json({ outcome: "reset" }));
  assert.ok(await view.findByText("Доступно сбросов: 0"));
  assert.ok(view.getByText("Сброс применён."));
  assert.ok(view.getByText("Осталось 100 %"));
});

test("настройки видимости скрывают карточку и позволяют вернуть её", async (t) => {
  const codex = provider("codex", "Codex", snapshot("codex@example.test"));
  let enabled = true;
  const current: Reply = () => listing({ ...codex, enabled })();
  function setEnabled(expected: boolean): Reply {
    return (init) => {
      assert.deepEqual(JSON.parse(String(init?.body)), { id: "codex", enabled: expected });
      enabled = expected;
      return Response.json({ providers: { codex: enabled } });
    };
  }
  setup(t, {
    "GET providers": [current, current, current, current, current],
    "POST providers": [setEnabled(false), setEnabled(true)],
  });

  const view = dashboard();
  await view.findByRole("link", { name: "Codex" });
  const { ProviderSettings } = await import("../../src/ui/settings/provider-settings");
  view.rerender(<ProviderSettings directory={[]} />);
  const toggle = () => view.getByRole("switch", { name: "Codex" }) as HTMLInputElement;
  fireEvent.click(await view.findByRole("switch", { name: "Codex" }));
  await waitFor(() => assert.equal(toggle().checked, false));

  const openSettings = () => view.rerender(<ProviderSettings directory={[]} />);
  view.rerender(<Dashboard directory={[]} openSettings={openSettings} />);
  assert.ok(await view.findByText("Все провайдеры выключены."));
  assert.equal(view.queryByRole("link", { name: "Codex" }), null);

  fireEvent.click(view.getByRole("button", { name: "Открыть настройки" }));
  fireEvent.click(await view.findByRole("switch", { name: "Codex" }));
  await waitFor(() => assert.equal(toggle().checked, true));
  view.rerender(<Dashboard directory={[]} openSettings={openSettings} />);
  assert.ok(await view.findByRole("link", { name: "Codex" }));
});

test("настройки показывают провайдер без подписок как неактивный со статусом No subs и серой иконкой", async (t) => {
  const active = provider("codex", "Codex", snapshot("codex@example.test"));
  const inactive: Provider = { id: "claude-code", name: "Claude Code", enabled: true, noSubs: true, accounts: [] };
  const reply: Reply = () => Response.json({
    providers: [active, inactive],
    refreshPolicy: { freshnessSeconds: 120, retrySeconds: 0 },
    refreshOverrides: { freshnessSeconds: null, retrySeconds: null },
    refreshDefaults: { freshnessSeconds: 120, retrySeconds: 0 },
    dashboardLanguage: "en",
    providerOrder: { sync: false, ids: ["codex", "claude-code"] },
  });
  setup(t, { "GET providers": [reply] });
  const { ProviderSettings } = await import("../../src/ui/settings/provider-settings");
  const view = render(<ProviderSettings directory={[]} />);
  const badge = await view.findByText("No subs");
  const claudeSwitch = view.getByRole("switch", { name: /Claude Code/ }) as HTMLInputElement;
  assert.equal(claudeSwitch.disabled, true);
  assert.equal(claudeSwitch.checked, false);
  assert.equal(badge.parentElement, claudeSwitch.closest("span")?.parentElement);
  const reorderBtn = view.getByRole("button", { name: "Reorder Claude Code" }) as HTMLButtonElement;
  assert.equal(reorderBtn.disabled, true);
  const row = claudeSwitch.closest("li");
  assert.ok(row?.innerHTML.includes("grayscale"));
});

test("settings save English and the dashboard localizes existing snapshots", async (t) => {
  const agy = provider("agy", "Antigravity", {
    ...snapshot("agy@example.test"),
    accountError: "Antigravity CLI не сообщил тариф.",
    limits: [{ name: "Antigravity", windows: [{ label: "5 ч", remainingPercent: 56 }] }],
  });
  let dashboardLanguage = "ru";
  const current: Reply = async () => Response.json({
    ...await (await listing(agy)()).json(),
    dashboardLanguage,
  });
  setup(t, {
    "GET providers": [current, current, current],
    "POST dashboard-language": [(init) => {
      assert.deepEqual(JSON.parse(String(init?.body)), { dashboardLanguage: "en" });
      dashboardLanguage = "en";
      return Response.json({ dashboardLanguage });
    }],
  });

  const { ProviderSettings } = await import("../../src/ui/settings/provider-settings");
  const view = render(<ProviderSettings directory={[]} />);
  const trigger = await view.findByRole("button", { name: "Language" });
  assert.equal(trigger.textContent, "Russian");
  fireEvent.keyDown(trigger, { key: "Enter" });
  const menu = await view.findByRole("menu");
  const options = within(menu);
  assert.deepEqual(options.getAllByRole("menuitemradio").map((option) => option.textContent?.replace("✓", "")), [
    "Chinese", "English", "French", "German", "Japanese", "Russian", "Spanish",
  ]);
  assert.ok(options.getByRole("menuitemradio", { name: "Russian", checked: true }));
  fireEvent.click(options.getByRole("menuitemradio", { name: "English" }));
  await waitFor(() => assert.equal(trigger.textContent, "English"));
  view.rerender(<Dashboard directory={[]} openSettings={() => {}} />);
  assert.ok(await view.findByText("Window · 5 h"));
  assert.ok(view.getByText("Remaining 56%"));
  assert.ok(view.getByText("Antigravity CLI did not report the plan."));

  view.rerender(<ProviderSettings directory={[]} />);
  assert.equal((await view.findByRole("button", { name: "Language" })).textContent, "English");
});

test("dashboard languages localize the machine row and its separator", async (t) => {
  const cases = [
    ["en", "Provider usage limits", "Refresh limits for Codex", "Updated", "Machines", ", "],
    ["zh-Hans", "服务商用量限额", "刷新 Codex 的限额", "更新时间", "机器", "、"],
    ["ja", "プロバイダーの使用量上限", "Codex の使用枠を更新", "最終更新", "マシン", "、"],
    ["es", "Límites de uso por proveedor", "Actualizar los límites de Codex", "Última actualización", "Máquinas", ", "],
    ["fr", "Limites d’utilisation par fournisseur", "Actualiser les limites de Codex", "Dernière actualisation", "Machines", ", "],
    ["de", "Nutzungslimits nach Anbieter", "Limits für Codex aktualisieren", "Zuletzt aktualisiert", "Geräte", ", "],
  ];
  const agy = provider("agy", "Antigravity", {
    accounts: [{
      accountId: "account-a",
      account: { email: "first@example.test" },
      updatedAt: "2026-12-12T10:00:00Z",
      machines: [
        { id: "server", name: "Server", status: "active" },
        { id: "laptop", name: "Laptop", status: "active" },
      ],
    }],
  });
  setup(t, {
    "GET providers": cases.map(([dashboardLanguage]) => () => Response.json({
      dashboardLanguage,
      providers: [provider("codex", "Codex", { machineIssues: [
        { id: "desktop", name: "Desktop", status: "profile-unavailable" },
      ] }), agy],
    })),
  });

  for (const [language, heading, refresh, updated, machinesLabel, separator] of cases) {
    const view = dashboard();
    const title = await view.findByRole("heading", { name: heading });
    assert.equal(title.closest("main")?.lang, language);
    const codex = view.getByRole("button", { name: refresh }).closest("article")!;
    assert.ok(within(codex).getByRole("region", { name: /Codex/ }));
    const machines = view.getAllByText(machinesLabel).find((row) => row.closest("article") !== codex)!;
    assert.equal(machines.nextElementSibling?.nextElementSibling?.textContent, updated);
    assert.equal(machines.nextElementSibling?.textContent, `Server${separator}Laptop`);
    view.unmount();
  }
});

test("карточки Antigravity показывают машины и обновляют выбранную учётную запись", async (t) => {
  const agy = provider("agy", "Antigravity", {
    machineIssues: [
      { id: "tablet", name: "Tablet", status: "profile-unavailable" },
      { id: "desktop", name: "Desktop", status: "email-unavailable" },
      { id: "phone", name: "Phone", status: "signed-out" },
    ],
    accounts: [
      {
        accountId: "account-a",
        account: { email: "first@example.test" },
        updatedAt: "2026-12-12T10:00:00Z",
        machines: [
          { id: "server", name: "Server", status: "active" },
          { id: "laptop", name: "Laptop", status: "offline", confirmedAt: "2026-12-12T10:00:00Z" },
          { id: "workspace", name: "Workspace", status: "unverified" },
        ],
      },
      {
        accountId: "account-b",
        account: { email: "second@example.test" },
        machines: [{ id: "desktop", name: "Desktop", status: "error" }],
      },
    ],
  });
  const reply = pendingResponse();
  const secondReply = pendingResponse();
  setup(t, {
    "GET providers": [listing(agy)],
    "GET limits/agy?account=account-a": [() => reply.promise],
    "GET limits/agy?account=account-b": [() => secondReply.promise],
  });
  const view = dashboard();
  const first = (await view.findByText("first@example.test")).closest("article")!;
  const second = view.getByText("second@example.test").closest("article")!;
  assert.ok(within(first).getByText("Server"));
  assert.ok(within(first).getByText("Laptop"));
  const machines = within(first).getByText("Машины");
  assert.equal(machines.nextElementSibling?.nextElementSibling?.textContent, "Обновлено");
  assert.equal(machines.nextElementSibling?.textContent, "Server, Laptop, Workspace, Tablet, Phone");
  assert.ok(within(first).getByRole("img", { name: "Активна" }));
  assert.ok(within(first).getByRole("img", { name: "Не в сети" }).classList.contains("bg-muted-foreground"));
  assert.ok(within(first).getByRole("img", { name: "Вход не выполнен" }).classList.contains("bg-muted-foreground"));
  const unverified = within(first).getAllByRole("img", { name: "Вход не проверен" });
  assert.ok(unverified[0].classList.contains("bg-muted-foreground"));
  assert.ok(unverified[1].classList.contains("bg-destructive"));
  assert.ok(within(second).getByRole("img", { name: "Почта недоступна" }).classList.contains("bg-destructive"));
  assert.ok(within(second).getByText("Desktop"));
  const machineError = within(first).getByRole("alert");
  assert.equal(machineError.textContent, "Tablet · Вход не проверен");
  assert.ok(machineError.classList.contains("text-destructive"));
  assert.ok(machineError.compareDocumentPosition(machines) & view.container.ownerDocument.defaultView!.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.equal(within(second).getByRole("alert").textContent, "Desktop · Почта недоступна");
  assert.equal(view.getAllByText("Tablet · Вход не проверен").length, 1);

  fireEvent.click(within(first).getByRole("button", { name: /Обновить/ }));
  await waitFor(() => assert.equal(first.getAttribute("aria-busy"), "true"));
  assert.equal(second.getAttribute("aria-busy"), "false");
  fireEvent.click(within(second).getByRole("button", { name: /Обновить/ }));
  await waitFor(() => assert.equal(second.getAttribute("aria-busy"), "true"));
  secondReply.resolve(Response.json({ ...agy, accounts: agy.accounts!.slice(0, 1) }));
  reply.resolve(Response.json({ ...agy, accounts: agy.accounts!.slice(0, 1) }));
  await waitFor(() => assert.equal(view.queryByText("second@example.test") === null, true));
});

test("при повторном открытии карточки Codex сохраняет ключ незавершённого сброса", async (t) => {
  const accountId = "codex-account";
  const entry = provider("codex", "Codex", { accounts: [{
    accountId,
    account: { email: "agent@example.test" },
    machines: [{ id: "server", name: "Server", status: "active" }],
    resets: { availableCount: 1, credits: [] },
  }] });
  const keys: string[] = [];
  const query = "GET limits/codex?account=" + accountId;
  const window = setup(t, {
    "GET providers": [listing(entry), listing(entry)],
    [query]: [() => Response.json(entry), () => Response.json(entry)],
    "POST reset": [
      (init) => {
        keys.push(new Headers(init?.headers).get("X-Codex-Reset-Id")!);
        assert.deepEqual(JSON.parse(String(init?.body)), { accountId });
        return Response.json({ error: "Unknown" }, { status: 503 });
      },
      (init) => {
        keys.push(new Headers(init?.headers).get("X-Codex-Reset-Id")!);
        return Response.json({ outcome: "alreadyRedeemed" });
      },
    ],
  });
  const confirm = t.mock.method(window, "confirm", () => true);
  const first = dashboard();
  fireEvent.click(await first.findByRole("button", { name: "Сбросить" }));
  await first.findByText(/Результат действия неизвестен/);
  first.unmount();
  const reopened = dashboard();
  fireEvent.click(await reopened.findByRole("button", { name: "Сбросить" }));
  await reopened.findByText(/Этот сброс уже был применён/);
  assert.equal(confirm.mock.callCount(), 1);
  assert.equal(keys.length, 2);
  assert.ok(keys[0]);
  assert.equal(keys[0], keys[1]);
});
