import { useState } from "react";
import { message, request, type AccountSubscription, type BillingCycle, type SubscriptionAccountRow, type SubscriptionsConfig } from "../limits-client";
import type { orderedProviders } from "../provider-directory";
import { fieldControlClass, fieldLabelClass, fieldRowClass } from "./field-style";
import { SubscriptionRow } from "./subscription-row";

type OrderedProvider = ReturnType<typeof orderedProviders>[number];

export function SubscriptionsSection({ initial, providers }: {
  initial: SubscriptionsConfig;
  providers: readonly OrderedProvider[];
}) {
  const [remindDays, setRemindDays] = useState(String(initial.remindDaysBefore));
  const [reminderTime, setReminderTime] = useState(initial.reminderTime);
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
    const value = trimmed === "" ? 3 : Number(trimmed);
    if (!Number.isInteger(value) || value < 0 || value > 365) {
      setError("Enter a whole number from 0 to 365.");
      return;
    }
    setError("");
    setRemindDays(String(value));
    try {
      const updated = await request<{ remindDaysBefore: number }>("subscription-reminders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ remindDaysBefore: value }),
      });
      setRemindDays(String(updated.remindDaysBefore));
    } catch (err) {
      setError(message(err));
    }
  }

  async function saveReminderTime(next: string) {
    setReminderTime(next);
    if (!/^\d{2}:\d{2}$/.test(next)) return;
    setError("");
    try {
      const updated = await request<{ reminderTime: string }>("subscription-reminders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reminderTime: next }),
      });
      setReminderTime(updated.reminderTime);
    } catch (err) {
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
          className={`${fieldControlClass} w-24 text-right`}
          value={remindDays}
          onChange={(event) => setRemindDays(event.currentTarget.value)}
          onBlur={(event) => void saveReminderDays(event.currentTarget.value)}
          onKeyDown={(event) => { if (event.key === "Enter") void saveReminderDays(event.currentTarget.value); }} />
      </div>
      <div className={fieldRowClass}>
        <div className="min-w-0 whitespace-normal">
          <label htmlFor="subscription-reminder-time" className={fieldLabelClass}>Reminder time</label>
          <p id="subscription-reminder-time-hint" className="text-muted-foreground">
            Server time ({initial.serverTimeZone})
          </p>
        </div>
        <input id="subscription-reminder-time" type="time"
          aria-describedby="subscription-reminder-time-hint"
          className={`${fieldControlClass} w-28`}
          value={reminderTime}
          onChange={(event) => void saveReminderTime(event.currentTarget.value)} />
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
