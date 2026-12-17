import { readFile, unlink } from "node:fs/promises";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import registry from "../locales/registry.json";
import type { ProviderOrder } from "../ui/provider-directory";
import type { RefreshPolicy } from "../ui/limits-client";
import { providerId, type ProviderId } from "./provider-contract";

const STORAGE_KEY = "provider-settings";
const MAX_SECONDS = 4_294_967_295;
const DEFAULT_REFRESH_POLICY: RefreshPolicy = { freshnessSeconds: 120, retrySeconds: 0 };
const DEFAULT_LANGUAGE = registry.default;
const SUPPORTED_LANGUAGES = new Set(Object.keys(registry.languages));

export const PROVIDERS: ReadonlyArray<{ id: ProviderId; name: string }> = [
  { id: "codex", name: "Codex" },
  { id: "kimi", name: "Kimi Code" },
  { id: "agy", name: "Antigravity" },
  { id: "claude-code", name: "Claude Code" },
  { id: "acp-opencode", name: "OpenCode Go" },
];

type RefreshOverrides = Record<keyof RefreshPolicy, number | null>;

type StoredSettings = {
  providers: Partial<Record<ProviderId, boolean>>;
  refreshPolicy: RefreshOverrides;
  dashboardLanguage: string;
  providerOrder: ProviderOrder;
};

export type SettingsSnapshot = {
  providers: Array<{ id: ProviderId; name: string; enabled: boolean }>;
  refreshPolicy: RefreshPolicy;
  refreshOverrides: RefreshOverrides;
  refreshDefaults: RefreshPolicy;
  dashboardLanguage: string;
  providerOrder: ProviderOrder;
};

export type SettingsStoreOptions = {
  legacySettingsPath?: string;
};

const secondsValue = z.number().int().min(0).max(MAX_SECONDS);

export const providerToggleSchema = z.strictObject({
  id: providerId,
  enabled: z.boolean(),
});

export const refreshPolicyUpdateSchema = z.strictObject({
  freshnessSeconds: secondsValue.nullable().optional(),
  retrySeconds: secondsValue.nullable().optional(),
}).refine((value) => value.freshnessSeconds !== undefined || value.retrySeconds !== undefined);

export const dashboardLanguageSchema = z.strictObject({
  dashboardLanguage: z.string().refine((value) => SUPPORTED_LANGUAGES.has(value)),
});

export const providerOrderSchema = z.strictObject({
  sync: z.boolean(),
  ids: z.array(providerId).refine((ids) => new Set(ids).size === ids.length),
});

function parseSeconds(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_SECONDS ? value : null;
}

function parseLanguage(value: unknown): string {
  return typeof value === "string" && SUPPORTED_LANGUAGES.has(value) ? value : DEFAULT_LANGUAGE;
}

function parseProviderOrder(value: unknown): ProviderOrder {
  if (!value || typeof value !== "object") return { sync: true, ids: [] };
  const record = value as Record<string, unknown>;
  const sync = typeof record.sync === "boolean" ? record.sync : true;
  const seen = new Set<string>();
  const ids = Array.isArray(record.ids)
    ? record.ids.filter((item): item is ProviderId => {
      const parsed = providerId.safeParse(item);
      if (!parsed.success || seen.has(parsed.data)) return false;
      seen.add(parsed.data);
      return true;
    })
    : [];
  return { sync, ids };
}

function defaultState(): StoredSettings {
  return {
    providers: {},
    refreshPolicy: { freshnessSeconds: null, retrySeconds: null },
    dashboardLanguage: DEFAULT_LANGUAGE,
    providerOrder: { sync: true, ids: [] },
  };
}

function normalizeStored(raw: unknown): StoredSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return defaultState();
  const data = raw as Record<string, unknown>;
  const providers: Partial<Record<ProviderId, boolean>> = {};
  const savedProviders = data.providers && typeof data.providers === "object" && !Array.isArray(data.providers)
    ? data.providers as Record<string, unknown>
    : data;
  for (const { id } of PROVIDERS) {
    if (typeof savedProviders[id] === "boolean") providers[id] = savedProviders[id];
  }
  const rawRefresh = data.refreshPolicy && typeof data.refreshPolicy === "object" && !Array.isArray(data.refreshPolicy)
    ? data.refreshPolicy as Record<string, unknown>
    : {};
  return {
    providers,
    refreshPolicy: {
      freshnessSeconds: parseSeconds(rawRefresh.freshnessSeconds),
      retrySeconds: parseSeconds(rawRefresh.retrySeconds),
    },
    dashboardLanguage: parseLanguage(data.dashboardLanguage),
    providerOrder: parseProviderOrder(data.providerOrder),
  };
}

function effectiveRefresh(overrides: RefreshOverrides): RefreshPolicy {
  return {
    freshnessSeconds: overrides.freshnessSeconds ?? DEFAULT_REFRESH_POLICY.freshnessSeconds,
    retrySeconds: overrides.retrySeconds ?? DEFAULT_REFRESH_POLICY.retrySeconds,
  };
}

function providerFlags(state: StoredSettings): Record<ProviderId, boolean> {
  return Object.fromEntries(PROVIDERS.map(({ id }) => [id, state.providers[id] !== false])) as Record<ProviderId, boolean>;
}

export function settingsStore(bb: BbPluginApi, options: SettingsStoreOptions = {}) {
  let serial: Promise<void> = Promise.resolve();
  let legacyChecked = !options.legacySettingsPath;

  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const task = serial.then(work, work);
    serial = task.then(() => undefined, () => undefined);
    return task;
  }

  async function migrateLegacy(): Promise<StoredSettings | undefined> {
    if (legacyChecked || !options.legacySettingsPath) return undefined;
    legacyChecked = true;
    let raw: string;
    try {
      raw = await readFile(options.legacySettingsPath, "utf8");
    } catch {
      return undefined;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return undefined;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const state = normalizeStored(parsed);
    await bb.storage.kv.set(STORAGE_KEY, state);
    await unlink(options.legacySettingsPath).catch(() => {});
    return state;
  }

  async function load(): Promise<StoredSettings> {
    const existing = await bb.storage.kv.get<unknown>(STORAGE_KEY);
    if (existing !== undefined) {
      legacyChecked = true;
      return normalizeStored(existing);
    }
    return (await migrateLegacy()) ?? defaultState();
  }

  function snapshot(): Promise<SettingsSnapshot> {
    return enqueue(async () => {
      const state = await load();
      return {
        providers: PROVIDERS.map(({ id, name }) => ({ id, name, enabled: state.providers[id] !== false })),
        refreshPolicy: effectiveRefresh(state.refreshPolicy),
        refreshOverrides: { ...state.refreshPolicy },
        refreshDefaults: { ...DEFAULT_REFRESH_POLICY },
        dashboardLanguage: state.dashboardLanguage,
        providerOrder: { sync: state.providerOrder.sync, ids: [...state.providerOrder.ids] },
      };
    });
  }

  function toggleProvider(input: z.output<typeof providerToggleSchema>) {
    return enqueue(async () => {
      const state = await load();
      state.providers[input.id] = input.enabled;
      await bb.storage.kv.set(STORAGE_KEY, state);
      return { providers: providerFlags(state) };
    });
  }

  function updateRefreshPolicy(input: z.output<typeof refreshPolicyUpdateSchema>) {
    return enqueue(async () => {
      const state = await load();
      if (input.freshnessSeconds !== undefined) state.refreshPolicy.freshnessSeconds = input.freshnessSeconds;
      if (input.retrySeconds !== undefined) state.refreshPolicy.retrySeconds = input.retrySeconds;
      await bb.storage.kv.set(STORAGE_KEY, state);
      return {
        refreshPolicy: effectiveRefresh(state.refreshPolicy),
        refreshOverrides: { ...state.refreshPolicy },
        refreshDefaults: { ...DEFAULT_REFRESH_POLICY },
      };
    });
  }

  function updateDashboardLanguage(input: z.output<typeof dashboardLanguageSchema>) {
    return enqueue(async () => {
      const state = await load();
      state.dashboardLanguage = input.dashboardLanguage;
      await bb.storage.kv.set(STORAGE_KEY, state);
      return { dashboardLanguage: state.dashboardLanguage };
    });
  }

  function updateProviderOrder(input: z.output<typeof providerOrderSchema>) {
    return enqueue(async () => {
      const state = await load();
      state.providerOrder = { sync: input.sync, ids: [...input.ids] };
      await bb.storage.kv.set(STORAGE_KEY, state);
      return { sync: state.providerOrder.sync, ids: [...state.providerOrder.ids] };
    });
  }

  return { snapshot, toggleProvider, updateRefreshPolicy, updateDashboardLanguage, updateProviderOrder };
}
