import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import * as React from "react";
import type { Provider, SubscriptionsConfig } from "../../src/shared/types";
import { Dashboard } from "../../src/ui/dashboard/dashboard";

let rtlPromise: Promise<typeof import("@testing-library/react")> | undefined;
function loadRtl() {
  return rtlPromise ??= import("@testing-library/react");
}

type Reply = (init?: RequestInit) => Response | Promise<Response>;
type Routes = Record<string, Reply[]>;

async function setup(t: TestContext, routes: Routes) {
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
      pluginSdkApp: {
        experimental_ProviderIcon: ({ provider }: { provider: { id?: string } }) => (
          <span data-provider-icon={provider.id ?? "fallback"} aria-hidden="true" />
        ),
      },
    },
  };
  const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(host, key)] as const);
  Object.assign(host, globals);
  const rtl = await loadRtl();

  const unexpected: string[] = [];
  t.mock.method(host, "fetch", async (input: string, init?: RequestInit) => {
    const prefix = "/api/v1/plugins/agent-usage-limits/http/api/";
    const route = `${init?.method ?? "GET"} ${input.startsWith(prefix) ? input.slice(prefix.length) : input}`;
    const reply = routes[route]?.shift();
    if (reply) return reply(init);
    unexpected.push(route);
    throw new Error(`Unexpected request: ${route}`);
  });

  t.after(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    rtl.cleanup();
    await new Promise((resolve) => setTimeout(resolve, 0));
    window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(host, key, descriptor);
      else Reflect.deleteProperty(host, key);
    }
    assert.deepEqual(unexpected, []);
    assert.deepEqual(Object.keys(routes).filter((route) => routes[route].length > 0), []);
  });

  return { window, ...rtl };
}

function providersResponse(
  providers: Provider[],
  dashboardLanguage = "ru",
  subscriptions?: SubscriptionsConfig,
): Reply {
  return () => Response.json({
    providers,
    dashboardLanguage,
    refreshDefaults: { freshnessSeconds: 120, retrySeconds: 0 },
    refreshOverrides: { freshnessSeconds: null, retrySeconds: null },
    subscriptions: subscriptions ?? {
      remindDaysBefore: 3,
      reminderTime: "20:00",
      serverTimeZone: "Europe/Moscow",
      accounts: [],
    },
  });
}

test("карточка показывает срок подписки после тарифа во всех локалях при наличии даты", async (t) => {
  const cases = [
    ["ru", "Тариф", "Срок", "Обновлено", "6 дн."],
    ["en", "Plan", "Expires", "Updated", "6 d"],
    ["zh-Hans", "订阅方案", "到期日期", "更新时间", "6天"],
    ["ja", "プラン", "有効期限", "最終更新", "6日"],
    ["es", "Plan", "Vencimiento", "Última actualización", "6 d"],
    ["fr", "Abonnement", "Expiration", "Dernière actualisation", "6 j"],
    ["de", "Tarif", "Gültig bis", "Zuletzt aktualisiert", "6 Tg."],
  ] as const;

  const codex: Provider = {
    id: "codex",
    name: "Codex",
    enabled: true,
    accounts: [
      {
        accountId: "acc-1",
        account: { email: "with-date@example.test", plan: "Plus" },
        updatedAt: "2026-12-16T10:00:00Z",
        subscription: { cycle: "monthly", activeUntil: "2026-12-20", remainingDays: 6 },
        machines: [{ id: "server", name: "Server", status: "active" }],
      },
      {
        accountId: "acc-2",
        account: { email: "without-date@example.test", plan: "Plus" },
        updatedAt: "2026-12-16T10:00:00Z",
        machines: [{ id: "server", name: "Server", status: "active" }],
      },
    ],
  };

  const { render, within } = await setup(t, {
    "GET providers": cases.map(([lang]) => providersResponse([codex], lang)),
  });

  for (const [lang, planLabel, expiryLabel, updatedLabel, remaining] of cases) {
    const view = render(<Dashboard directory={[]} openSettings={() => {}} />);
    const withDateCard = (await view.findByText("with-date@example.test")).closest("article")!;
    const withoutDateCard = view.getByText("without-date@example.test").closest("article")!;

    const formatter = new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" });
    const subscriptionDate = new Intl.DateTimeFormat(lang, { dateStyle: "medium" }).format(new Date(2026, 11, 20));
    const expiry = within(withDateCard).getByText(expiryLabel);
    assert.equal(expiry.tagName, "DT");
    assert.equal(expiry.previousElementSibling?.previousElementSibling?.textContent, planLabel);
    assert.equal(expiry.nextElementSibling?.textContent, `${subscriptionDate} · ${remaining}`);
    const machines = expiry.nextElementSibling?.nextElementSibling;
    assert.ok(machines && machines.classList.contains("mt-1.5"));
    assert.ok(machines.nextElementSibling?.classList.contains("mt-1.5"));
    assert.equal(within(withDateCard).getByRole("heading", { name: "Codex" }).textContent, "Codex");
    assert.equal(within(withDateCard).getByText(updatedLabel).nextElementSibling?.textContent,
      formatter.format(new Date("2026-12-16T10:00:00Z")));

    assert.equal(within(withoutDateCard).queryByText(expiryLabel), null);
    const machinesWithoutExpiry = within(withoutDateCard).getByText(updatedLabel)
      .previousElementSibling?.previousElementSibling;
    assert.ok(machinesWithoutExpiry && machinesWithoutExpiry.classList.contains("mt-1.5"));
    assert.equal(machinesWithoutExpiry.previousElementSibling?.previousElementSibling?.textContent, planLabel);
    view.unmount();
  }
});

test("блок Subscriptions в настройках отображает параметры напоминаний, список связок с иконкой очистки и сохраняет изменения", async (t) => {
  const savedReminders: Array<Record<string, unknown>> = [];
  const savedSubscriptions: Array<Record<string, unknown>> = [];

  const providers: Provider[] = [
    { id: "codex", name: "Codex", enabled: true },
    { id: "agy", name: "Antigravity", enabled: true },
  ];
  const subscriptions: SubscriptionsConfig = {
    remindDaysBefore: 3,
    reminderTime: "20:00",
    usesDefaultRemindDaysBefore: true,
    usesDefaultReminderTime: true,
    serverTimeZone: "Europe/Moscow",
    accounts: [
      {
        providerId: "codex",
        accountId: "acc-codex",
        email: "codex@example.test",
        cycle: "monthly",
        activeUntil: "2026-12-20",
      },
      {
        providerId: "agy",
        accountId: "acc-agy-offline",
        email: "offline@example.test",
      },
    ],
  };

  const { render, fireEvent, waitFor, within } = await setup(t, {
    "GET providers": [providersResponse(providers, "ru", subscriptions)],
    "POST subscription-reminders": [
      (init) => {
        const body = JSON.parse(String(init?.body));
        savedReminders.push(body);
        return Response.json({ remindDaysBefore: body.remindDaysBefore ?? 3, reminderTime: body.reminderTime ?? "20:00" });
      },
      (init) => {
        const body = JSON.parse(String(init?.body));
        savedReminders.push(body);
        return Response.json({ remindDaysBefore: body.remindDaysBefore ?? 5, reminderTime: body.reminderTime ?? "21:15" });
      },
    ],
    "POST subscriptions": [
      (init) => {
        const body = JSON.parse(String(init?.body));
        savedSubscriptions.push(body);
        return Response.json({ subscription: null });
      },
    ],
  });

  const { ProviderSettings } = await import("../../src/ui/settings/provider-settings");
  const view = render(<ProviderSettings directory={[]} />);

  const section = await view.findByRole("region", { name: "Subscriptions" });
  // Отдельный блок не находится внутри верхнего блока с Language
  const languageButton = view.getByRole("button", { name: "Language" });
  const dashboardSettings = view.getByRole("region", { name: "Dashboard" });
  const orderSettings = view.getByRole("region", { name: "Order" });
  assert.equal(dashboardSettings.parentElement, orderSettings.parentElement);
  assert.ok(dashboardSettings.contains(languageButton));
  assert.ok(within(dashboardSettings).getByLabelText("Snapshot freshness (s)"));
  assert.ok(within(dashboardSettings).getByLabelText("Retry on failure (s)"));
  assert.ok(within(orderSettings).getByRole("checkbox", { name: "Sync provider order" }));
  assert.ok(within(orderSettings).getByRole("list", { name: "Dashboard providers" }));
  assert.equal(section.contains(languageButton), false);

  const daysInput = within(section).getByLabelText("Remind before (days)") as HTMLInputElement;
  const timeInput = within(section).getByLabelText("Reminder time") as HTMLInputElement;
  assert.equal(daysInput.value, "");
  assert.equal(daysInput.placeholder, "3");
  assert.ok(daysInput.classList.contains("placeholder:text-foreground"));
  fireEvent.focus(daysInput);
  fireEvent.blur(daysInput);
  assert.ok(daysInput.classList.contains("placeholder:text-foreground"));
  assert.equal(daysInput.value, "");
  assert.equal(savedReminders.length, 0);
  assert.equal(timeInput.value, "");
  const defaultTime = within(section).getByText("20:00");
  assert.equal(defaultTime.classList.contains("text-muted-foreground"), false);
  fireEvent.focus(timeInput);
  assert.ok(defaultTime.classList.contains("text-muted-foreground"));
  fireEvent.blur(timeInput);
  assert.equal(defaultTime.classList.contains("text-muted-foreground"), false);
  assert.ok(within(section).getByText(/Europe\/Moscow/));

  // Изменение количества дней и времени запуска
  fireEvent.change(daysInput, { target: { value: "5" } });
  fireEvent.blur(daysInput);
  await waitFor(() => assert.equal(savedReminders.length, 1));
  assert.deepEqual(savedReminders[0], { remindDaysBefore: 5 });

  fireEvent.change(timeInput, { target: { value: "21:15" } });
  await waitFor(() => assert.equal(savedReminders.length, 2));
  assert.deepEqual(savedReminders[1], { reminderTime: "21:15" });

  // Строки списка: иконка провайдера, почта, дата, иконка очистки
  const rows = within(section).getAllByRole("listitem");
  assert.equal(rows.length, 2);

  const codexRow = within(rows[0]);
  assert.ok(rows[0].querySelector('[data-provider-icon="codex"]'));
  assert.ok(codexRow.getByText("codex@example.test"));
  const expectedDate = new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(new Date(2026, 11, 20));
  assert.ok(codexRow.getByRole("button", { name: new RegExp(expectedDate) }));
  const clearCodex = codexRow.getByRole("button", { name: /Clear subscription date for Codex · codex@example\.test/ });
  assert.equal(clearCodex.hasAttribute("disabled"), false);

  // Офлайн-аккаунт без даты — кнопка очистки неактивна
  const offlineRow = within(rows[1]);
  assert.ok(rows[1].querySelector('[data-provider-icon="acp-antigravity"]'));
  assert.ok(offlineRow.getByText("offline@example.test"));
  assert.ok(offlineRow.getByRole("button", { name: /Not set/ }));
  const clearOffline = offlineRow.getByRole("button", { name: /Clear subscription date for Antigravity · offline@example\.test/ });
  assert.equal(clearOffline.hasAttribute("disabled"), true);

  // Очистка даты иконкой корзины
  fireEvent.click(clearCodex);
  await waitFor(() => assert.equal(savedSubscriptions.length, 1));
  assert.deepEqual(savedSubscriptions[0], {
    providerId: "codex",
    accountId: "acc-codex",
    date: null,
  });
  await waitFor(() => assert.ok(codexRow.getByRole("button", { name: /Not set/ })));
  assert.equal(clearCodex.hasAttribute("disabled"), true);
});

test("поповер календаря выбирает One-time по умолчанию, сохраняет сразу по клику по дню и меняет период без пересчёта даты", async (t) => {
  const saved: Array<Record<string, unknown>> = [];
  const providers: Provider[] = [
    { id: "kimi", name: "Kimi Code", enabled: true },
  ];
  const subscriptions: SubscriptionsConfig = {
    remindDaysBefore: 3,
    reminderTime: "20:00",
    serverTimeZone: "Europe/Moscow",
    accounts: [
      {
        providerId: "kimi",
        accountId: "acc-kimi",
        email: "kimi@example.test",
      },
    ],
  };

  const { render, fireEvent, waitFor, within } = await setup(t, {
    "GET providers": [providersResponse(providers, "ru", subscriptions)],
    "POST subscriptions": [
      (init) => {
        const body = JSON.parse(String(init?.body));
        saved.push(body);
        return Response.json({ subscription: { cycle: body.cycle, activeUntil: body.date } });
      },
      (init) => {
        const body = JSON.parse(String(init?.body));
        saved.push(body);
        // Смена периода без пересчёта даты
        return Response.json({ subscription: { cycle: body.cycle, activeUntil: saved[0].date } });
      },
    ],
  });

  const { ProviderSettings } = await import("../../src/ui/settings/provider-settings");
  const view = render(<ProviderSettings directory={[]} />);
  const section = await view.findByRole("region", { name: "Subscriptions" });

  // Открываем поповер для аккаунта без даты
  const dateButton = within(section).getByRole("button", { name: /Subscription date for Kimi Code · kimi@example\.test/ });
  fireEvent.click(dateButton);

  const dialog = await view.findByRole("dialog", { name: /Subscription date for Kimi Code · kimi@example\.test/ });
  const once = within(dialog).getByRole("radio", { name: "One-time" }) as HTMLInputElement;
  const monthly = within(dialog).getByRole("radio", { name: "Monthly" }) as HTMLInputElement;
  const yearly = within(dialog).getByRole("radio", { name: "Yearly" }) as HTMLInputElement;
  assert.deepEqual(within(dialog).getAllByRole("radio"), [once, monthly, yearly]);
  assert.equal(once.checked, true);
  assert.equal(monthly.checked, false);
  assert.equal(yearly.checked, false);

  // Переключение на Yearly до выбора даты не отправляет запрос, а меняет выбранный период для следующего клика по календарю
  fireEvent.click(yearly);
  assert.equal(yearly.checked, true);
  assert.equal(monthly.checked, false);
  assert.equal(saved.length, 0);

  fireEvent.click(once);
  assert.equal(once.checked, true);
  const day10 = within(dialog).getByRole("button", { name: /10$/ });
  fireEvent.click(day10);

  await waitFor(() => assert.equal(saved.length, 1));
  assert.equal(saved[0].providerId, "kimi");
  assert.equal(saved[0].accountId, "acc-kimi");
  assert.equal(saved[0].email, "kimi@example.test");
  assert.equal(saved[0].cycle, "one-time");
  assert.match(String(saved[0].date), /^\d{4}-\d{2}-10$/);

  // Поповер закрылся, на кнопке отображается дата, возвращённая сервером
  await waitFor(() => assert.equal(view.queryByRole("dialog"), null));
  const [year, month, day] = String(saved[0].date).split("-").map(Number);
  const expectedDate = new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(new Date(year, month - 1, day));
  assert.ok(within(section).getByRole("button", { name: new RegExp(expectedDate) }));

  // Повторно открываем поповер и переключаем One-time → Yearly: сохраняется сразу без пересчёта даты
  fireEvent.click(within(section).getByRole("button", { name: new RegExp(expectedDate) }));
  const reopened = await view.findByRole("dialog");
  assert.ok(within(reopened).getByRole("radio", { name: "One-time", checked: true }));
  const yearlyAgain = within(reopened).getByRole("radio", { name: "Yearly" }) as HTMLInputElement;
  fireEvent.click(yearlyAgain);

  await waitFor(() => assert.equal(saved.length, 2));
  await waitFor(() => assert.equal(yearlyAgain.disabled, false));
  assert.deepEqual(saved[1], {
    providerId: "kimi",
    accountId: "acc-kimi",
    email: "kimi@example.test",
    cycle: "yearly",
  });
  assert.equal(yearlyAgain.checked, true);
  // Дата на кнопке не изменилась
  assert.ok(within(section).getByRole("button", { name: new RegExp(expectedDate) }));
});

test("поповер календаря открывается сверху, когда снизу не хватает места, и снизу при достаточном месте", async (t) => {
  const providers: Provider[] = [
    { id: "codex", name: "Codex", enabled: true },
  ];
  const subscriptions: SubscriptionsConfig = {
    remindDaysBefore: 3,
    reminderTime: "20:00",
    serverTimeZone: "Europe/Moscow",
    accounts: [
      {
        providerId: "codex",
        accountId: "acc-codex",
        email: "codex@example.test",
        cycle: "monthly",
        activeUntil: "2026-12-20",
      },
    ],
  };

  const { window, render, fireEvent, waitFor, within } = await setup(t, {
    "GET providers": [providersResponse(providers, "ru", subscriptions)],
  });
  Object.defineProperty(window, "innerHeight", { value: 600, configurable: true });
  Object.defineProperty(window, "innerWidth", { value: 400, configurable: true });

  const { ProviderSettings } = await import("../../src/ui/settings/provider-settings");
  const view = render(
    <div data-bb-plugin="agent-usage-limits">
      <ProviderSettings directory={[]} />
    </div>,
  );
  const section = await view.findByRole("region", { name: "Subscriptions" });
  const dateButton = within(section).getByRole("button", { name: /Subscription date for Codex · codex@example\.test/ });

  // Снизу всего 20px, сверху 548px → поповер должен открыться сверху и рендериться в портале (не внутри <li>)
  let buttonRect = { top: 548, bottom: 580, left: 260, right: 360, width: 100, height: 32, x: 260, y: 548, toJSON: () => ({}) };
  t.mock.method(dateButton, "getBoundingClientRect", () => buttonRect);

  fireEvent.click(dateButton);
  const topDialog = await view.findByRole("dialog");
  assert.equal(topDialog.parentElement, view.container.firstElementChild);
  await waitFor(() => assert.equal(topDialog.getAttribute("data-side"), "top"));
  assert.equal(topDialog.style.position, "fixed");

  // Повторный клик по кнопке закрывает поповер
  fireEvent.click(dateButton);
  await waitFor(() => assert.equal(view.queryByRole("dialog"), null));

  // Снизу 480px (достаточно места) → поповер открывается снизу
  buttonRect = { top: 88, bottom: 120, left: 260, right: 360, width: 100, height: 32, x: 260, y: 88, toJSON: () => ({}) };
  fireEvent.click(dateButton);
  const bottomDialog = await view.findByRole("dialog");
  await waitFor(() => assert.equal(bottomDialog.getAttribute("data-side"), "bottom"));
  assert.equal(bottomDialog.style.top, "124px");

  // Нажатие / фокус на поле выбора времени при открытом попапе закрывает попап
  const timeInput = within(section).getByLabelText("Reminder time");
  fireEvent.mouseDown(timeInput);
  await waitFor(() => assert.equal(view.queryByRole("dialog"), null));

  // Повторно открываем и проверяем закрытие через focus (например, системный пикер времени)
  fireEvent.click(dateButton);
  await view.findByRole("dialog");
  fireEvent.focusIn(timeInput);
  await waitFor(() => assert.equal(view.queryByRole("dialog"), null));
});
