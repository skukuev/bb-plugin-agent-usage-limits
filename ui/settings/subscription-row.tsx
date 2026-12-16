import { experimental_ProviderIcon as ProviderIcon, type ExperimentalProviderIconProps } from "@get-bb/plugin-sdk/app";
import { useRef } from "react";
import type { BillingCycle, SubscriptionAccountRow } from "../limits-client";
import { SubscriptionCalendar } from "./subscription-calendar";

const dateFormatter = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

function formatDateButton(value?: string) {
  if (!value) return "Not set";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  return dateFormatter.format(new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

function TrashIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
      className="size-4">
      <path d="M2.5 4h11M6 4V2.5h4V4M4.5 4l.5 9.5h6l.5-9.5M6.75 6.5v4.5M9.25 6.5v4.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function SubscriptionRow({
  row,
  providerName,
  icon,
  cycle,
  isOpen,
  isBusy,
  onToggleOpen,
  onCycleChange,
  onSelectDate,
  onClearDate,
  onClose,
}: {
  row: SubscriptionAccountRow;
  providerName: string;
  icon: ExperimentalProviderIconProps["provider"];
  cycle: BillingCycle;
  isOpen: boolean;
  isBusy: boolean;
  onToggleOpen: () => void;
  onCycleChange: (cycle: BillingCycle) => void;
  onSelectDate: (date: string) => void;
  onClearDate: () => void;
  onClose: () => void;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const label = `Subscription date for ${providerName} · ${row.email}`;
  return (
    <li className="bg-background px-3 py-1.5 text-sm">
      <div className="flex min-h-8 items-center gap-2">
        <ProviderIcon providerKind="agent" provider={icon} className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate" title={row.email}>{row.email}</span>
        <button ref={triggerRef} type="button" disabled={isBusy}
          aria-expanded={isOpen}
          aria-label={`${label}: ${formatDateButton(row.activeUntil)}`}
          className="h-8 shrink-0 rounded-md border border-border bg-background px-2.5 text-xs font-medium hover:bg-muted disabled:opacity-50"
          onClick={onToggleOpen}>
          {formatDateButton(row.activeUntil)}
        </button>
        <button type="button" disabled={!row.activeUntil || isBusy}
          aria-label={`Clear subscription date for ${providerName} · ${row.email}`}
          title="Clear date"
          className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40"
          onClick={onClearDate}>
          <TrashIcon />
        </button>
      </div>
      {isOpen && (
        <SubscriptionCalendar
          label={label}
          cycle={cycle}
          selectedDate={row.activeUntil}
          disabled={isBusy}
          triggerRef={triggerRef}
          onCycleChange={onCycleChange}
          onSelectDate={onSelectDate}
          onClose={onClose} />
      )}
    </li>
  );
}
