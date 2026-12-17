import type { ExperimentalProviderIconProps } from "@get-bb/plugin-sdk/app";
import type { Provider } from "./limits-client";

export type DirectoryProvider = ExperimentalProviderIconProps["provider"] & { displayName: string };

export type ProviderOrder = {
  sync: boolean;
  ids: string[];
};

export const defaultProviderOrder: ProviderOrder = { sync: true, ids: [] };

export function mergeDirectory(
  directory: readonly DirectoryProvider[],
  catalog?: readonly DirectoryProvider[],
): DirectoryProvider[] {
  if (!catalog?.length) return [...directory];
  const merged = directory.map((entry) => {
    if (entry.logoUrl || entry.icon) return entry;
    const fromCatalog = catalog.find((item) => item.id === entry.id);
    return fromCatalog ? { ...fromCatalog, ...entry, logoUrl: entry.logoUrl ?? fromCatalog.logoUrl } : entry;
  });
  const seen = new Set(merged.map((entry) => entry.id));
  for (const entry of catalog) {
    if (!seen.has(entry.id)) {
      merged.push(entry);
      seen.add(entry.id);
    }
  }
  return merged;
}

const directoryIds: Record<string, string> = {
  codex: "codex",
  kimi: "acp-kimi-code",
  agy: "acp-antigravity",
};

export function orderedProviders(
  providers: readonly Provider[],
  directory: readonly DirectoryProvider[],
  order: ProviderOrder = defaultProviderOrder,
) {
  const directoryById = new Map(directory.map((entry, order) => [entry.id, { entry, order }]));

  const manualOrder = new Map(order.ids.map((id, index) => [id, index]));

  return providers.map((provider) => {
    const id = directoryIds[provider.id] ?? provider.id;
    const match = directoryById.get(id);
    return {
      provider,
      icon: match?.entry ?? { id },
      name: match?.entry.displayName ?? provider.name,
      order: order.sync ? match?.order ?? directory.length : manualOrder.get(provider.id) ?? manualOrder.size,
    };
  }).sort((left, right) =>
    Number(Boolean(left.provider.noSubs)) - Number(Boolean(right.provider.noSubs))
    || left.order - right.order);
}
