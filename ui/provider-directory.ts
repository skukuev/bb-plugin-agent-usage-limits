import type { ExperimentalProviderIconProps } from "@get-bb/plugin-sdk/app";
import type { Provider } from "./limits-client";

export type DirectoryProvider = ExperimentalProviderIconProps["provider"] & { displayName: string };

const directoryIds: Record<string, string> = {
  codex: "codex",
  kimi: "acp-kimi-code",
  agy: "acp-antigravity",
};

export function orderedProviders(providers: readonly Provider[], directory: readonly DirectoryProvider[]) {
  const directoryById = new Map(directory.map((entry, order) => [entry.id, { entry, order }]));

  return providers.map((provider) => {
    const id = directoryIds[provider.id] ?? provider.id;
    const match = directoryById.get(id);
    return {
      provider,
      icon: match?.entry ?? { id },
      name: match?.entry.displayName ?? provider.name,
      order: match?.order ?? directory.length,
    };
  }).sort((left, right) => left.order - right.order);
}
