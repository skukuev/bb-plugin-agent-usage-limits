import assert from "node:assert/strict";
import test from "node:test";
import { Children, isValidElement, type ReactNode } from "react";
import type { Provider } from "../../limits-client";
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
