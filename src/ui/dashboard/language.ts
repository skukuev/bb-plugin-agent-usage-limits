import registry from "../../../locales/registry.json";
import en from "../../../locales/en/dashboard.json";
import ru from "../../../locales/ru/dashboard.json";
import zhHans from "../../../locales/zh-Hans/dashboard.json";
import ja from "../../../locales/ja/dashboard.json";
import es from "../../../locales/es/dashboard.json";
import fr from "../../../locales/fr/dashboard.json";
import de from "../../../locales/de/dashboard.json";
import providerMessageIds from "../../../locales/provider-message-ids.json";

export type DashboardLanguage = keyof typeof registry.languages;
export const dashboardLanguages = registry.languages;
export const defaultDashboardLanguage = registry.default as DashboardLanguage;

const catalogs = { en, ru, "zh-Hans": zhHans, ja, es, fr, de } satisfies Record<DashboardLanguage, typeof en>;
type MessageId = keyof typeof en.messages;
type ProviderMessageId = keyof typeof en.provider;

export function resolveDashboardLanguage(value: unknown): DashboardLanguage {
  return typeof value === "string" && Object.hasOwn(dashboardLanguages, value)
    ? value as DashboardLanguage
    : defaultDashboardLanguage;
}

export function dashboardText(language: DashboardLanguage) {
  return (id: MessageId) => catalogs[language].messages[id];
}

export type DashboardText = ReturnType<typeof dashboardText>;

function formats(language: DashboardLanguage) {
  return {
    date: new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }),
    calendarDate: new Intl.DateTimeFormat(language, { dateStyle: "medium" }),
    percent: new Intl.NumberFormat(language, { style: "percent", maximumFractionDigits: 1 }),
    number: new Intl.NumberFormat(language),
  };
}

export const dashboardFormats = Object.fromEntries(
  Object.keys(dashboardLanguages).map((language) => [language, formats(resolveDashboardLanguage(language))]),
) as Record<DashboardLanguage, ReturnType<typeof formats>>;

const providerIds: Readonly<Record<string, ProviderMessageId>> =
  providerMessageIds as Record<string, ProviderMessageId>;

export function localizeProviderText(text: string, language: DashboardLanguage) {
  const { provider } = catalogs[language];
  if (Object.hasOwn(providerIds, text)) return provider[providerIds[text]];
  const method = /^Codex вернул ошибку при вызове (.+)\.$/.exec(text);
  return method ? provider.codexMethodError.replace("{method}", () => method[1]) : text;
}
