import { useEffect, useId, useRef, useState } from "react";
import type { BillingCycle } from "../limits-client";

const monthFormatter = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" });
const weekdays = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

function initialMonth(selectedDate?: string) {
  const match = selectedDate ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(selectedDate) : null;
  if (match) return { year: Number(match[1]), month: Number(match[2]) - 1 };
  const today = new Date();
  return { year: today.getFullYear(), month: today.getMonth() };
}

function formatIso(year: number, monthIndex: number, day: number) {
  return `${String(year).padStart(4, "0")}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function SubscriptionCalendar({
  label,
  cycle,
  selectedDate,
  disabled,
  onCycleChange,
  onSelectDate,
  onClose,
}: {
  label: string;
  cycle: BillingCycle;
  selectedDate?: string;
  disabled?: boolean;
  onCycleChange: (cycle: BillingCycle) => void;
  onSelectDate: (date: string) => void;
  onClose: () => void;
}) {
  const radioName = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState(() => initialMonth(selectedDate));

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (target && containerRef.current && !containerRef.current.contains(target)) onClose();
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [onClose]);

  function shiftMonth(delta: number) {
    setView(({ year, month }) => {
      const next = new Date(year, month + delta, 1);
      return { year: next.getFullYear(), month: next.getMonth() };
    });
  }

  const firstWeekday = (new Date(view.year, view.month, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(view.year, view.month + 1, 0).getDate();
  const monthLabel = monthFormatter.format(new Date(view.year, view.month, 1));

  return (
    <div ref={containerRef} role="dialog" aria-label={label}
      className="mt-2 rounded-md border border-border bg-popover p-2.5 text-popover-foreground shadow-sm">
      <div role="radiogroup" aria-label="Billing cycle" className="mb-2.5 flex items-center gap-4 text-xs font-medium">
        {(["monthly", "yearly"] as const).map((option) => (
          <label key={option} className="inline-flex cursor-pointer items-center gap-1.5">
            <input type="radio" name={radioName} value={option} className="accent-foreground"
              checked={cycle === option} disabled={disabled}
              onChange={() => onCycleChange(option)} />
            <span>{option === "monthly" ? "Monthly" : "Yearly"}</span>
          </label>
        ))}
      </div>
      <div className="mb-2 flex items-center justify-between gap-2">
        <button type="button" aria-label="Previous month" disabled={disabled}
          className="flex size-7 items-center justify-center rounded-md border border-border text-xs hover:bg-muted disabled:opacity-50"
          onClick={() => shiftMonth(-1)}>
          ‹
        </button>
        <span className="text-xs font-medium">{monthLabel}</span>
        <button type="button" aria-label="Next month" disabled={disabled}
          className="flex size-7 items-center justify-center rounded-md border border-border text-xs hover:bg-muted disabled:opacity-50"
          onClick={() => shiftMonth(1)}>
          ›
        </button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-muted-foreground">
        {weekdays.map((day) => <span key={day}>{day}</span>)}
      </div>
      <div className="mt-1 grid grid-cols-7 gap-1">
        {Array.from({ length: firstWeekday }, (_, index) => <span key={`empty-${index}`} />)}
        {Array.from({ length: daysInMonth }, (_, index) => {
          const day = index + 1;
          const iso = formatIso(view.year, view.month, day);
          const isSelected = iso === selectedDate;
          return (
            <button key={iso} type="button" disabled={disabled}
              aria-label={iso} aria-pressed={isSelected}
              className={`h-7 rounded-md text-xs font-medium ${isSelected
                ? "bg-foreground text-background"
                : "hover:bg-muted"} disabled:opacity-50`}
              onClick={() => onSelectDate(iso)}>
              {day}
            </button>
          );
        })}
      </div>
    </div>
  );
}
