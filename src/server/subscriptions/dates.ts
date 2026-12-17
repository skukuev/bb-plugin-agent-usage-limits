import { z } from "zod";

export const billingCycleSchema = z.enum(["one-time", "monthly", "yearly"]);
export type BillingCycle = z.output<typeof billingCycleSchema>;

const calendarDatePattern = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseCalendarDate(value: string): { year: number; month: number; day: number } | undefined {
  const match = calendarDatePattern.exec(value);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return undefined;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > lastDay) return undefined;
  return { year, month, day };
}

export const calendarDateSchema = z.string().refine((value) => parseCalendarDate(value) !== undefined, "Invalid date.");

const reminderTimePattern = /^(\d{2}):(\d{2})$/;

export function parseReminderTime(value: string): { hours: number; minutes: number } | undefined {
  const match = reminderTimePattern.exec(value);
  if (!match) return undefined;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return undefined;
  return { hours, minutes };
}

export const reminderTimeSchema = z.string().refine(
  (value) => parseReminderTime(value) !== undefined,
  "Enter time in HH:MM format.",
);

export function formatCalendarDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function localCalendarDate(now: Date): string {
  return formatCalendarDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

function addBillingCycle(date: string, cycle: Exclude<BillingCycle, "one-time">, anchorDay: number): string {
  const parsed = parseCalendarDate(date);
  if (!parsed) throw new Error(`Invalid calendar date: ${date}`);
  const totalMonths = parsed.year * 12 + (parsed.month - 1) + (cycle === "yearly" ? 12 : 1);
  const year = Math.floor(totalMonths / 12);
  const month = (totalMonths % 12) + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return formatCalendarDate(year, month, Math.min(anchorDay, lastDay));
}

export function advanceUntilAtLeast(
  date: string,
  today: string,
  cycle: BillingCycle,
  anchorDay: number,
): string {
  if (cycle === "one-time") return date;
  let current = date;
  while (current < today) {
    current = addBillingCycle(current, cycle, anchorDay);
  }
  return current;
}

export function calendarDaysBetween(from: string, to: string): number {
  const start = parseCalendarDate(from);
  const end = parseCalendarDate(to);
  if (!start || !end) throw new Error("Invalid calendar date.");
  const startUtc = Date.UTC(start.year, start.month - 1, start.day);
  const endUtc = Date.UTC(end.year, end.month - 1, end.day);
  return Math.round((endUtc - startUtc) / 86_400_000);
}

export function isPastReminderTimeToday(now: Date, reminderTime: string): boolean {
  const parsed = parseReminderTime(reminderTime);
  if (!parsed) return false;
  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  return currentMinutes >= parsed.hours * 60 + parsed.minutes;
}

export function msUntilNextReminder(now: Date, reminderTime: string): number {
  const parsed = parseReminderTime(reminderTime) ?? { hours: 20, minutes: 0 };
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), parsed.hours, parsed.minutes, 0, 0);
  if (target.getTime() <= now.getTime()) {
    target.setDate(target.getDate() + 1);
  }
  return Math.max(1000, target.getTime() - now.getTime());
}

export function serverTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}
