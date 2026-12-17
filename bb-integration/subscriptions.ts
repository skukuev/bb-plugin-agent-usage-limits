import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { AccountCard, Provider, SubscriptionAccountRow, SubscriptionsConfig } from "../ui/limits-client";
import { accountKey, providerId, type ProviderId } from "./provider-contract";
import {
  advanceUntilAtLeast,
  billingCycleSchema,
  calendarDateSchema,
  calendarDaysBetween,
  isPastReminderTimeToday,
  localCalendarDate,
  msUntilNextReminder,
  parseCalendarDate,
  reminderTimeSchema,
  serverTimeZone,
  type BillingCycle,
} from "./subscription-dates";
import { sendSubscriptionReminder } from "./subscription-notifications";

const STORAGE_KEY = "subscription-reminders";
const DEFAULT_REMIND_DAYS_BEFORE = 3;
const DEFAULT_REMINDER_TIME = "20:00";
const DEFAULT_NAMES: Record<ProviderId, string> = {
  codex: "Codex",
  kimi: "Kimi Code",
  agy: "Antigravity",
  "claude-code": "Claude Code",
  "acp-opencode": "OpenCode Go",
};

type StoredSubscription = {
  providerId: ProviderId;
  accountId: string;
  email: string;
  cycle: BillingCycle;
  activeUntil: string;
  anchorDay: number;
  lastNotifiedFor?: string;
};

type StoredState = {
  reminderSettingsVersion: 1;
  remindDaysBefore: number | null;
  reminderTime: string | null;
  nextRunAt?: number;
  entries: Record<string, StoredSubscription>;
};

export const subscriptionUpdateSchema = z.union([
  z.strictObject({
    providerId,
    accountId: accountKey,
    email: z.string().trim().min(1),
    cycle: billingCycleSchema,
    date: calendarDateSchema,
  }),
  z.strictObject({
    providerId,
    accountId: accountKey,
    email: z.string().trim().min(1).optional(),
    cycle: billingCycleSchema,
  }),
  z.strictObject({
    providerId,
    accountId: accountKey,
    date: z.null(),
  }),
]);

export const reminderSettingsSchema = z.strictObject({
  remindDaysBefore: z.number().int().min(0).max(365).nullish(),
  reminderTime: reminderTimeSchema.nullish(),
});

export type SubscriptionOptions = {
  now?: () => Date;
  schedule?: (fn: () => void, ms: number) => () => void;
};

function entryKey(provider: ProviderId, accountId: string) {
  return `${provider}:${accountId}`;
}

export function subscriptionStore(
  bb: BbPluginApi,
  loadProviders: () => Promise<Array<{ id: string; name: string; enabled: boolean }>>,
  options: SubscriptionOptions = {},
) {
  const now = options.now ?? (() => new Date());
  const schedule = options.schedule ?? ((fn: () => void, ms: number) => {
    const timer = setTimeout(fn, Math.min(ms, 2_147_483_647));
    timer.unref?.();
    return () => clearTimeout(timer);
  });
  let cancelTimer: (() => void) | undefined;
  let disposed = false;
  let serial: Promise<void> = Promise.resolve();

  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const task = serial.then(work, work);
    serial = task.then(() => undefined, () => undefined);
    return task;
  }

  async function load(today = localCalendarDate(now())): Promise<StoredState> {
    const raw = await bb.storage.kv.get<Partial<StoredState>>(STORAGE_KEY);
    const state: StoredState = {
      reminderSettingsVersion: 1,
      // Older versions persisted defaults even when the user had not edited the fields.
      remindDaysBefore: raw?.reminderSettingsVersion === 1 || raw?.remindDaysBefore !== DEFAULT_REMIND_DAYS_BEFORE
        ? raw?.remindDaysBefore ?? null : null,
      reminderTime: raw?.reminderSettingsVersion === 1 || raw?.reminderTime !== DEFAULT_REMINDER_TIME
        ? raw?.reminderTime ?? null : null,
      nextRunAt: typeof raw?.nextRunAt === "number" && Number.isFinite(raw.nextRunAt) ? raw.nextRunAt : undefined,
      entries: raw?.entries && typeof raw.entries === "object" ? { ...raw.entries } : {},
    };
    let changed = raw !== undefined && raw?.reminderSettingsVersion !== 1;
    for (const [key, entry] of Object.entries(state.entries)) {
      if (entry.cycle !== "one-time" && entry.activeUntil < today) {
        state.entries[key] = {
          ...entry,
          activeUntil: advanceUntilAtLeast(entry.activeUntil, today, entry.cycle, entry.anchorDay),
        };
        changed = true;
      }
    }
    if (changed) await bb.storage.kv.set(STORAGE_KEY, state);
    return state;
  }

  function armTimer(delay: number) {
    cancelTimer?.();
    cancelTimer = undefined;
    if (disposed) return;
    cancelTimer = schedule(() => {
      void enqueue(() => runCheck(true));
    }, delay);
  }

  async function runCheck(force: boolean) {
    if (disposed) return;
    const state = await load();
    const current = now();
    const today = localCalendarDate(current);
    const missedScheduled = state.nextRunAt !== undefined && current.getTime() >= state.nextRunAt;
    const reminderTime = state.reminderTime ?? DEFAULT_REMINDER_TIME;
    const remindDaysBefore = state.remindDaysBefore ?? DEFAULT_REMIND_DAYS_BEFORE;
    const missedToday = isPastReminderTimeToday(current, reminderTime);
    let dirty = false;
    if (force || missedScheduled || missedToday) {
      if (remindDaysBefore >= 1) {
        const providerList = await loadProviders().catch(() => []);
        const enabled = new Map(providerList.filter((p) => p.enabled).map((p) => [p.id, p.name]));
        const due: Array<{ key: string; entry: StoredSubscription; name: string; daysLeft: number }> = [];
        for (const [key, entry] of Object.entries(state.entries)) {
          if (!enabled.has(entry.providerId)) continue;
          if (entry.lastNotifiedFor === entry.activeUntil) continue;
          const daysLeft = calendarDaysBetween(today, entry.activeUntil);
          if (daysLeft >= 0 && daysLeft <= remindDaysBefore) {
            due.push({ key, entry, name: enabled.get(entry.providerId) || DEFAULT_NAMES[entry.providerId], daysLeft });
          }
        }
        if (due.length > 0) {
          due.sort((a, b) => a.daysLeft - b.daysLeft || a.name.localeCompare(b.name) || a.entry.email.localeCompare(b.entry.email));
          const delivered = await sendSubscriptionReminder(bb, due.map(({ entry, name, daysLeft }) => ({
            providerName: name,
            email: entry.email,
            activeUntil: entry.activeUntil,
            daysLeft,
          })));
          if (delivered) {
            for (const { key, entry } of due) {
              state.entries[key] = { ...entry, lastNotifiedFor: entry.activeUntil };
            }
            dirty = true;
          }
        }
      }
    }
    const delay = msUntilNextReminder(current, reminderTime);
    const nextRunAt = current.getTime() + delay;
    if (state.nextRunAt !== nextRunAt) {
      state.nextRunAt = nextRunAt;
      dirty = true;
    }
    if (dirty) await bb.storage.kv.set(STORAGE_KEY, state);
    armTimer(delay);
  }

  async function attachToProvider(provider: Provider): Promise<Provider> {
    if (!provider.accounts?.length) return provider;
    const id = providerId.safeParse(provider.id);
    if (!id.success) return provider;
    const { state, today } = await enqueue(async () => {
      const today = localCalendarDate(now());
      return { state: await load(today), today };
    });
    const accounts: AccountCard[] = provider.accounts.map((account) => {
      const entry = state.entries[entryKey(id.data, account.accountId)];
      return entry
        ? {
          ...account,
          subscription: {
            cycle: entry.cycle,
            activeUntil: entry.activeUntil,
            remainingDays: Math.max(0, calendarDaysBetween(today, entry.activeUntil)),
          },
        }
        : account;
    });
    return { ...provider, accounts };
  }

  async function buildConfig(providers: Provider[]): Promise<SubscriptionsConfig> {
    const state = await enqueue(load);
    const rows = new Map<string, SubscriptionAccountRow>();
    for (const provider of providers) {
      const id = providerId.safeParse(provider.id);
      if (!id.success) continue;
      for (const account of provider.accounts ?? []) {
        const key = entryKey(id.data, account.accountId);
        const stored = state.entries[key];
        rows.set(key, {
          providerId: id.data,
          accountId: account.accountId,
          email: account.account.email,
          ...(stored ? { cycle: stored.cycle, activeUntil: stored.activeUntil } : {}),
        });
      }
    }
    for (const [key, stored] of Object.entries(state.entries)) {
      if (!rows.has(key)) {
        rows.set(key, {
          providerId: stored.providerId,
          accountId: stored.accountId,
          email: stored.email,
          cycle: stored.cycle,
          activeUntil: stored.activeUntil,
        });
      }
    }
    return {
      remindDaysBefore: state.remindDaysBefore ?? DEFAULT_REMIND_DAYS_BEFORE,
      reminderTime: state.reminderTime ?? DEFAULT_REMINDER_TIME,
      usesDefaultRemindDaysBefore: state.remindDaysBefore === null,
      usesDefaultReminderTime: state.reminderTime === null,
      serverTimeZone: serverTimeZone(),
      accounts: [...rows.values()].sort((a, b) =>
        a.providerId.localeCompare(b.providerId) || a.email.localeCompare(b.email)),
    };
  }

  async function saveSubscription(input: z.output<typeof subscriptionUpdateSchema>) {
    return enqueue(async () => {
      const state = await load();
      const key = entryKey(input.providerId, input.accountId);
      if ("date" in input && input.date === null) {
        delete state.entries[key];
      } else if ("date" in input) {
        const parsed = parseCalendarDate(input.date)!;
        const today = localCalendarDate(now());
        const activeUntil = advanceUntilAtLeast(input.date, today, input.cycle, parsed.day);
        const existing = state.entries[key];
        state.entries[key] = {
          providerId: input.providerId,
          accountId: input.accountId,
          email: input.email,
          cycle: input.cycle,
          activeUntil,
          anchorDay: parsed.day,
          lastNotifiedFor: existing?.activeUntil === activeUntil ? existing.lastNotifiedFor : undefined,
        };
      } else {
        const existing = state.entries[key];
        if (!existing) return null;
        state.entries[key] = {
          ...existing,
          email: input.email ?? existing.email,
          cycle: input.cycle,
          activeUntil: advanceUntilAtLeast(existing.activeUntil, localCalendarDate(now()), input.cycle, existing.anchorDay),
        };
      }
      await bb.storage.kv.set(STORAGE_KEY, state);
      const saved = state.entries[key];
      await runCheck(false);
      return saved ? { cycle: saved.cycle, activeUntil: saved.activeUntil } : null;
    });
  }

  async function saveReminderSettings(input: z.output<typeof reminderSettingsSchema>) {
    return enqueue(async () => {
      const state = await load();
      if (input.remindDaysBefore !== undefined) state.remindDaysBefore = input.remindDaysBefore;
      if (input.reminderTime !== undefined) state.reminderTime = input.reminderTime;
      await bb.storage.kv.set(STORAGE_KEY, state);
      await runCheck(false);
      return {
        remindDaysBefore: state.remindDaysBefore ?? DEFAULT_REMIND_DAYS_BEFORE,
        reminderTime: state.reminderTime ?? DEFAULT_REMINDER_TIME,
      };
    });
  }

  function start() {
    void enqueue(() => runCheck(false));
  }

  function checkDue() {
    void enqueue(() => runCheck(false));
  }

  function dispose() {
    disposed = true;
    cancelTimer?.();
    cancelTimer = undefined;
  }

  return { attachToProvider, buildConfig, saveSubscription, saveReminderSettings, start, checkDue, dispose };
}
