import { useState } from "react";
import { message, request, type AccountSubscription, type BillingCycle, type SubscriptionAccountRow, type SubscriptionsConfig } from "../limits-client";
import type { orderedProviders } from "../provider-directory";
import { fieldControlClass, fieldLabelClass, fieldRowClass } from "./field-style";
import { SubscriptionRow } from "./subscription-row";

const reminderFieldClass = `${fieldControlClass} w-24`;

type OrderedProvider = ReturnType<typeof orderedProviders>[number];

export function SubscriptionsSection({ initial, providers }: {
  initial: SubscriptionsConfig;
  providers: readonly OrderedProvider[];
}) {
  const [savedDays, setSavedDays] = useState(initial.usesDefaultRemindDaysBefore ? "" : String(initial.remindDaysBefore));
  const [remindDays, setRemindDays] = useState(savedDays);
  const [reminderTime, setReminderTime] = useState(initial.usesDefaultReminderTime ? "" : initial.reminderTime);
  const [mutedDaysDefault, setMutedDaysDefault] = useState(false);
  const [mutedTimeDefault, setMutedTimeDefault] = useState(false);
  const [accounts, setAccounts] = useState<SubscriptionAccountRow[]>(initial.accounts);
  const [draftCycles, setDraftCycles] = useState<Record<string, BillingCycle>>({});
  const [openKey, setOpenKey] = useState<string>();
  const [busyKey, setBusyKey] = useState<string>();
  const [error, setError] = useState("");

  const providerMeta = new Map(providers.map((entry, index) => [entry.provider.id, { ...entry, index }]));
  const sortedAccounts = [...accounts].sort((a, b) => {
    const leftOrder = providerMeta.get(a.providerId)?.index ?? providers.length;
    const rightOrder = providerMeta.get(b.providerId)?.index ?? providers.length;
    return leftOrder - rightOrder || a.email.localeCompare(b.email);
  });

  function updateAccount(providerId: string, accountId: string, subscription: AccountSubscription | null) {
    setAccounts((current) => current.map((entry) => {
      if (entry.providerId !== providerId || entry.accountId !== accountId) return entry;
      return subscription
        ? { ...entry, cycle: subscription.cycle, activeUntil: subscription.activeUntil }
        : { providerId: entry.providerId, accountId: entry.accountId, email: entry.email };
    }));
  }

  async function saveReminderDays(raw: string) {
    const trimmed = raw.trim();
    const value = trimmed === "" ? null : Number(trimmed);
    if (value !== null && (!Number.isInteger(value) || value < 0 || value > 365)) {
      setError("Enter a whole number from 0 to 365.");
      return;
    }
    setError("");
    const next = value === null ? "" : String(value);
    setRemindDays(next);
    if (next === savedDays) return;
    try {
      await request("subscription-reminders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ remindDaysBefore: value }),
      });
      setSavedDays(next);
    } catch (err) {
      setError(message(err));
    }
  }

  async function saveReminderTime(next: string) {
    if (next && !/^\d{2}:\d{2}$/.test(next)) return;
    setReminderTime(next);
    setError("");
    try {
      await request("subscription-reminders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reminderTime: next || null }),
      });
    } catch (err) {
      setReminderTime((current) => current === next ? reminderTime : current);
      setError(message(err));
    }
  }

  async function postSubscription(
    key: string,
    providerId: string,
    accountId: string,
    body: Record<string, unknown>,
    closeAfter = false,
  ) {
    setBusyKey(key);
    setError("");
    try {
      const { subscription } = await request<{ subscription: AccountSubscription | null }>("subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      updateAccount(providerId, accountId, subscription);
      if (closeAfter) setOpenKey(undefined);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusyKey(undefined);
    }
  }

  return (
    <section aria-labelledby="subscriptions-heading"
      className="mt-3 space-y-3 rounded-lg border border-border bg-card p-3 text-sm text-card-foreground">
      <h3 id="subscriptions-heading" className="text-sm font-semibold">Subscriptions</h3>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <div className={fieldRowClass}>
        <div className="min-w-0 whitespace-normal">
          <label htmlFor="subscription-remind-days" className={fieldLabelClass}>Remind before (days)</label>
          <p id="subscription-remind-days-hint" className="text-muted-foreground">0: Off</p>
        </div>
        <input id="subscription-remind-days" type="number" min={0} max={365} step={1}
          aria-describedby="subscription-remind-days-hint"
          className={`${reminderFieldClass} text-right ${mutedDaysDefault
            ? "placeholder:text-muted-foreground placeholder:opacity-70"
            : "placeholder:text-foreground placeholder:opacity-100"}`}
          placeholder="3"
          value={remindDays}
          onChange={(event) => setRemindDays(event.currentTarget.value)}
          onFocus={() => setMutedDaysDefault(true)}
          onBlur={(event) => {
            setMutedDaysDefault(false);
            if (!event.currentTarget.validity.badInput) void saveReminderDays(event.currentTarget.value);
          }}
          onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
      </div>
      <div className={fieldRowClass}>
        <div className="min-w-0 whitespace-normal">
          <label htmlFor="subscription-reminder-time" className={fieldLabelClass}>Reminder time</label>
          <p id="subscription-reminder-time-hint" className="text-muted-foreground">
            Server time ({initial.serverTimeZone})
          </p>
        </div>
        <div className={`${reminderFieldClass} relative flex items-center justify-end gap-2 focus-within:ring-1 focus-within:ring-ring`}>
          <span aria-hidden="true" className={!reminderTime && mutedTimeDefault ? "text-muted-foreground opacity-70" : undefined}>
            {reminderTime || "20:00"}
          </span>
          <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor"
            strokeWidth="1.5" strokeLinecap="round" className="size-4 shrink-0">
            <circle cx="8" cy="8" r="6" />
            <path d="M8 4.5V8l2.5 1.5" />
          </svg>
          <input id="subscription-reminder-time" type="time"
            aria-describedby="subscription-reminder-time-hint"
            className="absolute inset-0 size-full cursor-pointer opacity-0 [&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:inset-0 [&::-webkit-calendar-picker-indicator]:size-full"
            value={reminderTime}
            onFocus={() => setMutedTimeDefault(true)}
            onBlur={() => setMutedTimeDefault(false)}
            onClick={(event) => {
              const input = event.currentTarget;
              if (typeof input.showPicker === "function") {
                input.showPicker();
                event.preventDefault();
              }
            }}
            onChange={(event) => void saveReminderTime(event.currentTarget.value)} />
        </div>
      </div>
      {sortedAccounts.length === 0 ? (
        <p className="text-muted-foreground">No discovered accounts yet.</p>
      ) : (
        <ul aria-label="Subscription accounts" className="divide-y divide-border rounded-md border border-border">
          {sortedAccounts.map((row) => {
            const key = `${row.providerId}:${row.accountId}`;
            const meta = providerMeta.get(row.providerId);
            const cycle = row.cycle ?? draftCycles[key] ?? "monthly";
            return (
              <SubscriptionRow
                key={key}
                row={row}
                providerName={meta?.name ?? row.providerId}
                icon={meta?.icon ?? { id: row.providerId }}
                cycle={cycle}
                isOpen={openKey === key}
                isBusy={busyKey === key}
                onToggleOpen={() => setOpenKey(openKey === key ? undefined : key)}
                onCycleChange={(next) => {
                  setDraftCycles((current) => ({ ...current, [key]: next }));
                  if (row.activeUntil) {
                    void postSubscription(key, row.providerId, row.accountId, {
                      providerId: row.providerId, accountId: row.accountId, email: row.email, cycle: next,
                    });
                  }
                }}
                onSelectDate={(date) => void postSubscription(key, row.providerId, row.accountId, {
                  providerId: row.providerId, accountId: row.accountId, email: row.email, cycle, date,
                }, true)}
                onClearDate={() => void postSubscription(key, row.providerId, row.accountId, {
                  providerId: row.providerId, accountId: row.accountId, date: null,
                }, openKey === key)}
                onClose={() => setOpenKey(undefined)} />
            );
          })}
        </ul>
      )}
    </section>
  );
}
