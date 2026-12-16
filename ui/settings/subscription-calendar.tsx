import { type CSSProperties, type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { BillingCycle } from "../limits-client";

const monthFormatter = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" });
const cycleOptions = [
  ["one-time", "One-time"],
  ["monthly", "Monthly"],
  ["yearly", "Yearly"],
] as const satisfies readonly (readonly [BillingCycle, string])[];
const weekdays = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const GAP = 4;
const PADDING = 8;
const FALLBACK_WIDTH = 256;
const FALLBACK_HEIGHT = 270;

type Placement = {
  side: "top" | "bottom";
  style: CSSProperties;
};

function initialMonth(selectedDate?: string) {
  const match = selectedDate ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(selectedDate) : null;
  if (match) return { year: Number(match[1]), month: Number(match[2]) - 1 };
  const today = new Date();
  return { year: today.getFullYear(), month: today.getMonth() };
}

function formatIso(year: number, monthIndex: number, day: number) {
  return `${String(year).padStart(4, "0")}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function computePlacement(trigger: HTMLElement, popup: HTMLElement | null): Placement {
  const rect = trigger.getBoundingClientRect();
  const popupRect = popup?.getBoundingClientRect();
  const width = popupRect && popupRect.width > 0 ? popupRect.width : FALLBACK_WIDTH;
  const height = popupRect && popupRect.height > 0 ? popupRect.height : FALLBACK_HEIGHT;
  const spaceBelow = window.innerHeight - rect.bottom - PADDING;
  const spaceAbove = rect.top - PADDING;
  const side: "top" | "bottom" = spaceBelow < height + GAP && spaceAbove > spaceBelow ? "top" : "bottom";
  const left = Math.max(PADDING, Math.min(rect.right - width, window.innerWidth - width - PADDING));
  if (side === "top") {
    const bottom = Math.max(PADDING, Math.min(window.innerHeight - rect.top + GAP, window.innerHeight - PADDING));
    return { side, style: { position: "fixed", bottom: `${bottom}px`, left: `${left}px` } };
  }
  const top = Math.max(PADDING, Math.min(rect.bottom + GAP, Math.max(PADDING, window.innerHeight - height - PADDING)));
  return { side, style: { position: "fixed", top: `${top}px`, left: `${left}px` } };
}

export function SubscriptionCalendar({
  label,
  cycle,
  selectedDate,
  disabled,
  triggerRef,
  onCycleChange,
  onSelectDate,
  onClose,
}: {
  label: string;
  cycle: BillingCycle;
  selectedDate?: string;
  disabled?: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onCycleChange: (cycle: BillingCycle) => void;
  onSelectDate: (date: string) => void;
  onClose: () => void;
}) {
  const radioName = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState(() => initialMonth(selectedDate));
  const [placement, setPlacement] = useState<Placement>(() =>
    triggerRef.current
      ? computePlacement(triggerRef.current, null)
      : { side: "bottom", style: { position: "fixed", top: `${PADDING}px`, left: `${PADDING}px` } },
  );

  useLayoutEffect(() => {
    function update() {
      if (triggerRef.current) setPlacement(computePlacement(triggerRef.current, containerRef.current));
    }
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [triggerRef, view]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    function isInside(target: Node | null, includeTrigger: boolean) {
      if (!target) return false;
      if (containerRef.current?.contains(target)) return true;
      return includeTrigger && Boolean(triggerRef.current?.contains(target));
    }
    function onOutsidePointer(event: Event) {
      if (!isInside(event.target as Node | null, true)) onClose();
    }
    function onFocusIn(event: FocusEvent) {
      if (!isInside(event.target as Node | null, true)) onClose();
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onOutsidePointer, true);
    document.addEventListener("mousedown", onOutsidePointer, true);
    document.addEventListener("focusin", onFocusIn, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onOutsidePointer, true);
      document.removeEventListener("mousedown", onOutsidePointer, true);
      document.removeEventListener("focusin", onFocusIn, true);
    };
  }, [onClose, triggerRef]);

  function shiftMonth(delta: number) {
    setView(({ year, month }) => {
      const next = new Date(year, month + delta, 1);
      return { year: next.getFullYear(), month: next.getMonth() };
    });
  }

  const firstWeekday = (new Date(view.year, view.month, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(view.year, view.month + 1, 0).getDate();
  const monthLabel = monthFormatter.format(new Date(view.year, view.month, 1));

  const calendar = (
    <div ref={containerRef} role="dialog" aria-label={label} data-side={placement.side}
      style={placement.style}
      className="z-50 w-64 rounded-md border border-border bg-popover p-2.5 text-popover-foreground shadow-md">
      <div role="radiogroup" aria-label="Billing cycle" className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-xs font-medium">
        {cycleOptions.map(([option, name]) => (
          <label key={option} className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap">
            <input type="radio" name={radioName} value={option} className="accent-foreground"
              checked={cycle === option} disabled={disabled}
              onChange={() => onCycleChange(option)} />
            <span>{name}</span>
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

  // BB scopes the plugin stylesheet to its root.
  const pluginRoot = triggerRef.current?.closest(
    "[data-bb-plugin=agent-usage-limits], [data-bb-plugin-root]:not([data-bb-plugin])",
  );
  return pluginRoot ? createPortal(calendar, pluginRoot) : calendar;
}
