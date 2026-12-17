import { z } from "zod";

export const hostProviderId = z.enum(["codex", "kimi", "agy"]);
export type HostProviderId = z.output<typeof hostProviderId>;

export const sdkProviderId = z.enum(["claude-code", "acp-opencode"]);
export type SdkProviderId = z.output<typeof sdkProviderId>;

export const providerId = z.enum(["codex", "kimi", "agy", "claude-code", "acp-opencode"]);
export type ProviderId = z.output<typeof providerId>;

export type ProviderMetadata = {
  id: ProviderId;
  name: string;
  bbCatalogId: string;
  kind: "host" | "bb-sdk";
};

export const PROVIDERS: readonly ProviderMetadata[] = [
  { id: "codex", name: "Codex", bbCatalogId: "codex", kind: "host" },
  { id: "kimi", name: "Kimi Code", bbCatalogId: "acp-kimi-code", kind: "host" },
  { id: "agy", name: "Antigravity", bbCatalogId: "acp-antigravity", kind: "host" },
  { id: "claude-code", name: "Claude Code", bbCatalogId: "claude-code", kind: "bb-sdk" },
  { id: "acp-opencode", name: "OpenCode Go", bbCatalogId: "acp-opencode", kind: "bb-sdk" },
];

const byId = new Map<string, ProviderMetadata>(PROVIDERS.map((entry) => [entry.id, entry]));

export function providerName(id: string): string {
  return byId.get(id)?.name ?? id;
}

export function bbCatalogId(id: string): string {
  return byId.get(id)?.bbCatalogId ?? id;
}

export function providerUsageUrl(id: string, region?: string): string | undefined {
  switch (id) {
    case "codex":
      return "https://chatgpt.com/settings/usage?tab=overview";
    case "kimi":
      return region === "Международный"
        ? "https://www.kimi.ai/settings/subscription"
        : "https://www.kimi.com/membership/subscription?tab=quota";
    case "agy":
      return "https://gemini.google.com/usage?pli=1";
    case "claude-code":
      return "https://claude.ai/settings/usage";
    case "acp-opencode":
      return "https://opencode.ai/console/subscriptions";
  }
}
