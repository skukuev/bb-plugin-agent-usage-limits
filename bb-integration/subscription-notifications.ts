import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { parseCalendarDate } from "./subscription-dates";

export type DueSubscription = {
  providerName: string;
  email: string;
  activeUntil: string;
  daysLeft: number;
};

const notifyOutputSchema = z.object({
  ok: z.literal(true),
  channels: z.array(z.enum(["web", "desktop", "mobile"])),
});

const shortDateFormatter = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const fullDateFormatter = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" });

function formatCalendar(date: string, formatter: Intl.DateTimeFormat) {
  const parsed = parseCalendarDate(date)!;
  return formatter.format(new Date(parsed.year, parsed.month - 1, parsed.day));
}

function formatPayload(due: readonly DueSubscription[]) {
  if (due.length === 1) {
    const [item] = due;
    const when = item.daysLeft === 0 ? "today" : item.daysLeft === 1 ? "in 1 day" : `in ${item.daysLeft} days`;
    const body = `${item.providerName} (${item.email}) active until ${formatCalendar(item.activeUntil, fullDateFormatter)} (${when})`;
    return { title: "Subscription payment reminder", body: body.slice(0, 180) };
  }
  const parts = due.map((item) =>
    `${item.providerName} (${item.email}, ${formatCalendar(item.activeUntil, shortDateFormatter)})`);
  let body = "";
  for (let i = 0; i < parts.length; i++) {
    const next = body ? `${body}, ${parts[i]}` : parts[i];
    const remaining = parts.length - i - 1;
    const suffix = remaining > 0 ? ` +${remaining} more` : "";
    if (next.length + suffix.length > 180) {
      const left = parts.length - i;
      body = body ? `${body} +${left} more` : parts[i].slice(0, 180);
      break;
    }
    body = next;
  }
  return { title: "Subscription payment reminders", body: body.slice(0, 180) };
}

export async function sendSubscriptionReminder(bb: BbPluginApi, due: readonly DueSubscription[]): Promise<boolean> {
  const payload = formatPayload(due);
  const sent = await bb.sdk.plugins?.callRpc({
    pluginId: "push-notifications",
    method: "notifications.send",
    input: payload,
    outputSchema: notifyOutputSchema,
  }).catch(() => undefined);
  return Boolean(sent && sent.channels.length > 0);
}
