import type { LimitWindow } from "../ui/limits-client";

export type SdkUsageWindow = {
  label: string;
  usedPercent: number;
  resetsAt: string | null;
  cost?: { limitUsdCents: number; usedUsdCents: number };
  kind?: unknown;
  model?: unknown;
};

export type LimitGroup = {
  name: string;
  windows: LimitWindow[];
};

const KNOWN_MODEL_QUALIFIERS = ["Opus", "Sonnet", "Haiku", "Gemini", "Claude"];

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function durationFromKind(kind: unknown): { label: string; durationMins: number } | undefined {
  const normalized = nonEmpty(kind)?.toLowerCase();
  if (!normalized) return undefined;
  if (normalized === "five-hour" || normalized === "five_hour" || normalized === "5h" || normalized === "session") {
    return { label: "5 ч", durationMins: 300 };
  }
  if (normalized === "weekly" || normalized === "seven-day" || normalized === "seven_day" || normalized === "7d" || normalized === "1w") {
    return { label: "1 нед", durationMins: 10080 };
  }
  if (normalized === "monthly" || normalized === "month" || normalized === "30d" || normalized === "1m") {
    return { label: "1 мес", durationMins: 43200 };
  }
  return undefined;
}

function durationFromLabel(label: string): { label: string; durationMins?: number } {
  if (/\b(5\s*h|five[- ]?hour|current\s+session|session)\b/i.test(label)) {
    return { label: "5 ч", durationMins: 300 };
  }
  if (/\b(7\s*d|1\s*w|seven[- ]?day|week(ly)?)\b/i.test(label)) {
    return { label: "1 нед", durationMins: 10080 };
  }
  if (/\b(30\s*d|1\s*m|month(ly)?)\b/i.test(label)) {
    return { label: "1 мес", durationMins: 43200 };
  }
  return { label: "Неизвестно" };
}

function groupName(window: SdkUsageWindow, defaultGroupName: string): string {
  const explicitModel = nonEmpty(window.model);
  if (explicitModel) return explicitModel;
  const colon = /^([^:]+):\s*(.+)$/.exec(window.label);
  if (colon) {
    const prefix = colon[1].trim();
    if (prefix && !/^(current\s+session|session|weekly|monthly|usage|limit)$/i.test(prefix)) {
      return prefix;
    }
  }
  for (const model of KNOWN_MODEL_QUALIFIERS) {
    if (new RegExp(`\\b${model}\\b`, "i").test(window.label) && !defaultGroupName.toLowerCase().includes(model.toLowerCase())) {
      return model;
    }
  }
  return defaultGroupName;
}

export function mapSdkWindows(windows: readonly SdkUsageWindow[], defaultGroupName: string): LimitGroup[] {
  const groups = new Map<string, LimitWindow[]>();
  for (const raw of windows) {
    if (raw.cost !== undefined) continue;
    if (typeof raw.usedPercent !== "number" || !Number.isFinite(raw.usedPercent)) continue;
    const duration = durationFromKind(raw.kind) ?? durationFromLabel(raw.label);
    const remainingPercent = Math.min(100, Math.max(0, 100 - raw.usedPercent));
    const name = groupName(raw, defaultGroupName);
    const list = groups.get(name) ?? [];
    list.push({
      label: duration.label,
      ...(duration.durationMins !== undefined ? { durationMins: duration.durationMins } : {}),
      remainingPercent,
      resetsAt: raw.resetsAt ?? null,
    });
    groups.set(name, list);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => Number(b === defaultGroupName) - Number(a === defaultGroupName) || a.localeCompare(b))
    .map(([name, list]) => ({ name, windows: list }));
}
