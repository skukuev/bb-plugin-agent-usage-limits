import assert from "node:assert/strict";
import test from "node:test";
import { Children, isValidElement, type ReactNode } from "react";
import type { Provider } from "../../limits-client";
import { mergeDirectory, orderedProviders } from "../../provider-directory";
import { ProviderCard } from "../provider-card";

function elements(node: ReactNode): Array<React.ReactElement<{ children?: ReactNode; href?: string; target?: string }>> {
  return Children.toArray(node).flatMap((child) =>
    isValidElement<{ children?: ReactNode; href?: string; target?: string }>(child)
      ? [child, ...elements(child.props.children)]
      : []);
}

function assertTitleLink(provider: Provider, href: string) {
  const card = ProviderCard({ provider, icon: { id: provider.id }, pending: false, refresh: () => {} });
  const title = elements(card).find(({ type }) => type === "h2");
  assert.ok(title);
  const links = elements(title.props.children).filter(({ type }) => type === "a");
  assert.equal(links.length, 1);
  assert.equal(links[0].props.children, provider.name);
  assert.equal(links[0].props.href, href);
  assert.equal(links[0].props.target, "_blank");
}

test("название карточки Codex ведёт на обзор использования", () => {
  assertTitleLink({ id: "codex", name: "Codex", enabled: true },
    "https://chatgpt.com/settings/usage?tab=overview");
});

test("карточка Kimi выбирает ссылку по региону последнего снимка", () => {
  const provider = { id: "kimi", name: "Kimi Code", enabled: true };
  assertTitleLink({ ...provider, account: { region: "Международный" } },
    "https://www.kimi.ai/settings/subscription");
  assertTitleLink(provider, "https://www.kimi.com/membership/subscription?tab=quota");
});

test("название карточки Antigravity ведёт на Gemini Usage", () => {
  assertTitleLink({ id: "agy", name: "Antigravity", enabled: true },
    "https://gemini.google.com/usage?pli=1");
});

test("карточка Claude Code ведёт на claude.ai и показывает Аккаунт для метки #N", () => {
  assertTitleLink({ id: "claude-code", name: "Claude Code", enabled: true },
    "https://claude.ai/settings/usage");
  const card = ProviderCard({
    provider: {
      id: "claude-code",
      name: "Claude Code",
      enabled: true,
      account: { email: "Claude Code #1", identityKind: "account", plan: "Max" },
      updatedAt: "2026-12-17T00:00:00Z",
      machineIssues: [{ id: "m1", name: "laptop", status: "session-expired" }],
    },
    icon: { id: "claude-code" },
    language: "ru",
    pending: false,
    refresh: () => {},
  });
  const all = elements(card);
  const dts = all.filter(({ type }) => type === "dt").map(({ props }) => props.children);
  assert.ok(dts.includes("Аккаунт"));
  assert.ok(!dts.includes("Почта"));
  const machineErrorsEl = all.find(({ type }) => typeof type === "function" && type.name === "MachineErrors");
  assert.ok(machineErrorsEl);
  const renderedErrors = (machineErrorsEl.type as (props: unknown) => ReactNode)(machineErrorsEl.props);
  const alerts = elements(renderedErrors).filter(({ type }) => type === "p").map(({ props }) =>
    Array.isArray(props.children) ? props.children.join("") : String(props.children ?? ""));
  assert.ok(alerts.some((text) => text.includes("laptop") && text.includes("Сессия истекла")));
});

test("карточка OpenCode Go ведёт на раздел подписок OpenCode Console", () => {
  assertTitleLink({ id: "acp-opencode", name: "OpenCode Go", enabled: true },
    "https://opencode.ai/console/subscriptions");
});

test("mergeDirectory подхватывает иконку отключённого провайдера Claude Code из каталога BB", () => {
  const active = [{ id: "codex", displayName: "Codex", logoUrl: "/api/v1/system/providers/codex/logo" }];
  const catalog = [
    ...active,
    { id: "claude-code", displayName: "Claude Code", logoUrl: "/api/v1/plugins/provider-claude-code/assets/icon?h=abc" },
  ];
  const merged = mergeDirectory(active, catalog);
  const rows = orderedProviders([
    { id: "codex", name: "Codex", enabled: true },
    { id: "claude-code", name: "Claude Code", enabled: true },
  ], merged);
  const claude = rows.find(({ provider }) => provider.id === "claude-code");
  assert.ok(claude && "logoUrl" in claude.icon);
  assert.equal(claude.icon.logoUrl, "/api/v1/plugins/provider-claude-code/assets/icon?h=abc");
  assert.equal(claude.name, "Claude Code");
});

test("orderedProviders всегда выносит неактивные провайдеры noSubs вниз списка при sync и ручном порядке", () => {
  const directory = [
    { id: "acp-antigravity", displayName: "Antigravity" },
    { id: "codex", displayName: "Codex" },
    { id: "acp-opencode", displayName: "opencode" },
    { id: "acp-kimi-code", displayName: "Kimi Code" },
    { id: "claude-code", displayName: "Claude Code" },
  ];
  const providers: Provider[] = [
    { id: "codex", name: "Codex", enabled: true, noSubs: false },
    { id: "kimi", name: "Kimi Code", enabled: true, noSubs: false },
    { id: "agy", name: "Antigravity", enabled: true, noSubs: false },
    { id: "claude-code", name: "Claude Code", enabled: true, noSubs: true },
    { id: "acp-opencode", name: "OpenCode Go", enabled: true, noSubs: true },
  ];
  const synced = orderedProviders(providers, directory, { sync: true, ids: [] });
  assert.deepEqual(synced.map(({ provider }) => provider.id), [
    "agy", "codex", "kimi", "acp-opencode", "claude-code",
  ]);
  const manual = orderedProviders(providers, directory, {
    sync: false,
    ids: ["acp-opencode", "kimi", "claude-code", "codex", "agy"],
  });
  assert.deepEqual(manual.map(({ provider }) => provider.id), [
    "kimi", "codex", "agy", "acp-opencode", "claude-code",
  ]);
});
