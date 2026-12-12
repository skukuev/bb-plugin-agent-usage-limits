import { experimental_ProviderIcon as ProviderIcon, type ExperimentalProviderIconProps } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import { buttonClass, request, type DashboardLanguage, type LimitWindow, type Provider } from "../limits-client";

import { dashboardFormats, dashboardText, type DashboardText } from "./language";
import { localizeProviderText } from "./provider-text";

type Formats = (typeof dashboardFormats)[DashboardLanguage];

function timestamp(value?: number | string | null) {
  if (value == null) return NaN;
  return new Date(typeof value === "number" ? value * 1000 : value).getTime();
}

function date(value: number | string | null | undefined, t: DashboardText, formats: Formats) {
  const time = timestamp(value);
  return Number.isNaN(time) ? t("Неизвестно") : formats.date.format(time);
}

function timeUntilReset(value: LimitWindow["resetsAt"], t: DashboardText) {
  const time = timestamp(value);
  if (Number.isNaN(time)) return null;
  const minutes = Math.max(0, Math.floor((time - Date.now()) / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  if (days > 0) return `${days} ${t("дн")} ${hours} ${t("ч")}`;
  if (hours > 0) return `${hours} ${t("ч")} ${minutes % 60} ${t("мин")}`;
  return `${minutes} ${t("мин")}`;
}

function duration(window: LimitWindow, language: DashboardLanguage, t: DashboardText) {
  if (window.label) return localizeProviderText(window.label, language);
  const minutes = window.durationMins;
  if (!minutes) return t("Неизвестно");
  if (minutes % 10080 === 0) return `${minutes / 10080} ${t("нед")}`;
  if (minutes % 1440 === 0) return `${minutes / 1440} ${t("дн")}`;
  if (minutes % 60 === 0) return `${minutes / 60} ${t("ч")}`;
  return `${minutes} ${t("мин")}`;
}

function Window({ window, language, t, formats }: {
  window: LimitWindow; language: DashboardLanguage; t: DashboardText; formats: Formats;
}) {
  const rawPercent = window.remainingPercent ?? (window.usedPercent == null ? null : 100 - window.usedPercent);
  const percent = rawPercent != null && Number.isFinite(rawPercent)
    ? Math.min(100, Math.max(0, rawPercent)) : null;
  const remaining = percent == null
    ? window.remainingCount == null ? t("Неизвестно") : `${formats.number.format(window.remainingCount)} ${t("запр.")}`
    : formats.percent.format(percent / 100);
  const untilReset = timeUntilReset(window.resetsAt, t);
  return (
    <li className="rounded-md border border-border p-2 text-sm">
      <div className="flex flex-wrap justify-between gap-x-3">
        <span>{t("Окно")} · {duration(window, language, t)}</span>
        <strong>{t("Осталось")} {remaining}{untilReset && ` · ${untilReset}`}</strong>
      </div>
      {percent != null && (
        <div role="meter" aria-label={t("Остаток лимита")} aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={percent} aria-valuetext={remaining}
          className="my-1 h-1.5 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full"
            style={{ width: `${percent}%`, backgroundColor: "var(--usage-limit-fill, var(--foreground))" }} />
        </div>
      )}
      <p className="text-muted-foreground">{t("Сброс")} {date(window.resetsAt, t, formats)}</p>
      {window.codeUsedPercent != null && (
        <p className="text-muted-foreground">{t("Использовано Kimi Code")} {formats.percent.format(window.codeUsedPercent / 100)}</p>
      )}
    </li>
  );
}

const resetOutcomes: Record<string, Parameters<DashboardText>[0]> = {
  reset: "Сброс применён.",
  alreadyRedeemed: "Этот сброс уже был применён.",
  nothingToReset: "Сейчас нет лимитов для сброса.",
  noCredit: "Доступные сбросы закончились.",
  unknown: "Результат действия неизвестен. Повтор использует тот же запрос.",
};

function Reset({ provider, refresh, t, formats }: {
  provider: Provider; refresh: () => void; t: DashboardText; formats: Formats;
}) {
  const [resetting, setResetting] = useState(false);
  const [key, setKey] = useState<string>();
  const [status, setStatus] = useState("");
  const resets = provider.resets;

  async function reset() {
    if (!key && !window.confirm(t("Сбросить лимиты Codex?"))) return;
    const id = key ?? crypto.randomUUID();
    setKey(id);
    setResetting(true);
    try {
      const result = await request<{ outcome: string }>("reset", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Codex-Reset-Id": id },
        body: "{}",
      });
      setKey(undefined);
      setStatus(result.outcome);
    } catch {
      setStatus("unknown");
    } finally {
      setResetting(false);
      refresh();
    }
  }

  return (
    <div className="space-y-1 text-sm">
      {resets && <p>{t("Доступно сбросов")}: {resets.availableCount}</p>}
      {resets?.credits.map((reset, index) => (
        <p key={index} className="text-muted-foreground">{t("Срок действия")}: {date(reset.expiresAt, t, formats)}</p>
      ))}
      {(key || (resets != null && resets.availableCount > 0)) && (
        <button type="button" className={buttonClass} disabled={resetting || (!key && !!provider.error)} onClick={() => void reset()}>
          {resetting ? t("Выполняется сброс") : t("Сбросить")}
        </button>
      )}
      {status && <p role="status">{Object.hasOwn(resetOutcomes, status) ? t(resetOutcomes[status]) : status}</p>}
    </div>
  );
}

function usageUrl(provider: Provider) {
  switch (provider.id) {
    case "codex":
      return "https://chatgpt.com/settings/usage?tab=overview";
    case "kimi":
      return provider.account?.region === "Международный"
        ? "https://www.kimi.ai/settings/subscription"
        : "https://www.kimi.com/membership/subscription?tab=quota";
    case "agy":
      return "https://gemini.google.com/usage?pli=1";
  }
}

export function ProviderCard({ provider, icon, pending, refresh, language = "en" }: {
  provider: Provider;
  language?: DashboardLanguage;
  icon: ExperimentalProviderIconProps["provider"];
  pending: boolean;
  refresh: () => void;
}) {
  const url = usageUrl(provider);
  const t = dashboardText(language);
  const formats = dashboardFormats[language];
  return (
    <article className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-3 text-card-foreground" aria-busy={pending}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex min-w-0 items-center gap-2 font-semibold">
          <ProviderIcon providerKind="agent" provider={icon} className="size-5 shrink-0" aria-hidden />
          {url ? (
            <a className="break-words underline underline-offset-2" href={url} target="_blank" rel="noopener noreferrer">
              {provider.name}
            </a>
          ) : <span className="break-words">{provider.name}</span>}
        </h2>
        {pending ? (
          <span role="status" className="inline-flex items-center gap-2 text-sm text-muted-foreground">
            <span aria-hidden="true" className="size-3 animate-spin rounded-full border border-current border-r-transparent" />
            {t("Обновление")}
          </span>
        ) : (
          <button type="button" className={buttonClass}
            aria-label={`${t("Обновить лимиты")} ${provider.name}`} onClick={refresh}>
            {t("Обновить")}
          </button>
        )}
      </div>
      {provider.error && <p role="alert" className="break-words text-sm text-destructive">{localizeProviderText(provider.error, language)}</p>}
      {provider.accountError && <p role="alert" className="text-sm text-destructive">{localizeProviderText(provider.accountError, language)}</p>}
      {provider.updatedAt && (
        <>
          <dl className="grid gap-x-3 gap-y-1 break-words text-sm" style={{ gridTemplateColumns: "auto minmax(0, 1fr)" }}>
            <dt className="text-muted-foreground">{t("Почта")}</dt><dd>{provider.account?.email ?? t("Неизвестно")}</dd>
            <dt className="text-muted-foreground">{t("Тариф")}</dt><dd>{provider.account?.plan ?? t("Неизвестно")}</dd>
            <dt className="text-muted-foreground">{t("Обновлено")}</dt><dd>{date(provider.updatedAt, t, formats)}</dd>
          </dl>
          {provider.limits?.length === 0 && <p className="text-sm text-muted-foreground">{t("Нет данных об окнах лимитов.")}</p>}
          {provider.limits?.map((group, index) => (
            <section key={index} className="space-y-1">
              <h3 className="break-words text-sm font-medium">{group.name}</h3>
              <ul className="space-y-1">{group.windows.map((window, index) => <Window key={index} window={window} language={language} t={t} formats={formats} />)}</ul>
            </section>
          ))}
        </>
      )}
      {provider.id === "codex" && <Reset key={provider.account?.email} provider={provider} refresh={refresh} t={t} formats={formats} />}
    </article>
  );
}
