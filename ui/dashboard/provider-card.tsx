import { experimental_ProviderIcon as ProviderIcon, type ExperimentalProviderIconProps } from "@get-bb/plugin-sdk/app";
import { Fragment, useState } from "react";
import { buttonClass, isMachineIssueError, request, type LimitWindow, type Machine, type MachineIssue, type Provider } from "../limits-client";

import { dashboardFormats, dashboardText, defaultDashboardLanguage, localizeProviderText, type DashboardLanguage, type DashboardText } from "./language";

type Formats = (typeof dashboardFormats)[DashboardLanguage];

function timestamp(value?: number | string | null) {
  if (value == null) return NaN;
  return new Date(typeof value === "number" ? value * 1000 : value).getTime();
}

function date(value: number | string | null | undefined, t: DashboardText, formats: Formats) {
  const time = timestamp(value);
  return Number.isNaN(time) ? t("unknown") : formats.date.format(time);
}

function calendarDate(value: string, t: DashboardText, formats: Formats) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return t("unknown");
  const parsed = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(parsed.getTime()) ? t("unknown") : formats.calendarDate.format(parsed);
}

function timeUntilReset(time: number, t: DashboardText) {
  if (Number.isNaN(time)) return null;
  const minutes = Math.max(0, Math.floor((time - Date.now()) / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  if (days > 0) return `${days} ${t("days")} ${hours} ${t("hours")}`;
  if (hours > 0) return `${hours} ${t("hours")} ${minutes % 60} ${t("minutes")}`;
  return `${minutes} ${t("minutes")}`;
}

const windowDurations = new Map([
  ["5 ч", 5 * 60],
  ["1 нед", 7 * 24 * 60],
  ["1 мес", 30 * 24 * 60],
]);

function windowSortDuration({ durationMins, label }: LimitWindow) {
  if (durationMins != null && Number.isFinite(durationMins) && durationMins > 0) return durationMins;
  return (label && windowDurations.get(label)) || Number.MAX_VALUE;
}

function duration(window: LimitWindow, language: DashboardLanguage, t: DashboardText) {
  if (window.label) return localizeProviderText(window.label, language);
  const minutes = window.durationMins;
  if (!minutes) return t("unknown");
  if (minutes % 10080 === 0) return `${minutes / 10080} ${t("weeks")}`;
  if (minutes % 1440 === 0) return `${minutes / 1440} ${t("days")}`;
  if (minutes % 60 === 0) return `${minutes / 60} ${t("hours")}`;
  return `${minutes} ${t("minutes")}`;
}

function Window({ window, language, t, formats }: {
  window: LimitWindow; language: DashboardLanguage; t: DashboardText; formats: Formats;
}) {
  const rawPercent = window.remainingPercent ?? (window.usedPercent == null ? null : 100 - window.usedPercent);
  const percent = rawPercent != null && Number.isFinite(rawPercent)
    ? Math.min(100, Math.max(0, rawPercent)) : null;
  const remaining = percent == null
    ? window.remainingCount == null ? t("unknown") : `${formats.number.format(window.remainingCount)} ${t("requests")}`
    : formats.percent.format(percent / 100);
  const resetTime = timestamp(window.resetsAt);
  const untilReset = timeUntilReset(resetTime, t);
  return (
    <li className="rounded-md border border-border p-2 text-sm">
      <div className="flex flex-wrap justify-between gap-x-3">
        <span>{t("window")} · {duration(window, language, t)}</span>
        <strong>{t("remaining")} {remaining}{untilReset && ` · ${untilReset}`}</strong>
      </div>
      {percent != null && (
        <div role="meter" aria-label={t("remainingQuota")} aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={percent} aria-valuetext={remaining}
          className="my-1 h-1.5 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full"
            style={{ width: `${percent}%`, backgroundColor: "var(--usage-limit-fill, var(--foreground))" }} />
        </div>
      )}
      <p className="text-muted-foreground">
        {t("resets")} · {Number.isNaN(resetTime) ? t("unknown") : formats.date.format(resetTime)}
      </p>
      {window.codeUsedPercent != null && (
        <p className="text-muted-foreground">{t("kimiUsage")} {formats.percent.format(window.codeUsedPercent / 100)}</p>
      )}
    </li>
  );
}

const resetOutcomes: Record<string, Parameters<DashboardText>[0]> = {
  reset: "resetApplied",
  alreadyRedeemed: "resetAlreadyApplied",
  nothingToReset: "nothingToReset",
  noCredit: "noResetCredit",
  unknown: "resetUnknown",
  sourceUnavailable: "resetSourceUnavailable",
};

function pendingReset(accountId: string | undefined, update?: string | null) {
  if (!accountId) return undefined;
  const item = `agent-usage-limits:reset:${accountId}`;
  try {
    if (update === null) window.sessionStorage.removeItem(item);
    else if (update !== undefined) window.sessionStorage.setItem(item, update);
    return window.sessionStorage.getItem(item) ?? undefined;
  } catch {
    return undefined;
  }
}

function Reset({ provider, refresh, t, formats }: {
  provider: Provider; refresh: () => void; t: DashboardText; formats: Formats;
}) {
  const [resetting, setResetting] = useState(false);
  const [key, setKey] = useState(() => pendingReset(provider.accountId));
  const [status, setStatus] = useState(key ? "unknown" : "");
  const resets = provider.resets;

  async function reset() {
    if (!key && !window.confirm(t("confirmReset"))) return;
    const id = key ?? crypto.randomUUID();
    pendingReset(provider.accountId, id);
    setKey(id);
    setResetting(true);
    try {
      const result = await request<{ outcome: string }>("reset", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Codex-Reset-Id": id },
        body: JSON.stringify({ accountId: provider.accountId }),
      });
      pendingReset(provider.accountId, null);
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
      {resets && <p>{t("resetsAvailable")}: {resets.availableCount}</p>}
      {resets?.credits.map((reset, index) => (
        <p key={index} className="text-muted-foreground">{t("expires")}: {date(reset.expiresAt, t, formats)}</p>
      ))}
      {(key || (resets != null && resets.availableCount > 0)) && (
        <button type="button" className={buttonClass} disabled={resetting || (!key && !!provider.error)} onClick={() => void reset()}>
          {resetting ? t("resetting") : t("reset")}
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
    case "claude-code":
      return "https://claude.ai/settings/usage";
    case "acp-opencode":
      return "https://opencode.ai/console/subscriptions";
  }
}

const machineStatuses = {
  active: "machineActive",
  offline: "machineOffline",
  unverified: "machineUnverified",
  error: "machineUnverified",
  "email-unavailable": "machineEmailUnavailable",
  "session-expired": "machineSessionExpired",
  "profile-unavailable": "machineUnverified",
  "signed-out": "machineSignedOut",
} as const;

function MachineErrors({ errors, t, provider }: {
  errors: MachineIssue[];
  t: DashboardText;
  provider: string;
}) {
  return (
    <section className="space-y-1" aria-label={t("machineIssues").replace("{provider}", () => provider)}>
      {errors.map(({ id, name, status }) => (
        <p key={id} role="alert" className="break-words text-sm text-destructive">{name} · {t(machineStatuses[status])}</p>
      ))}
    </section>
  );
}

export function ProviderCard({ provider, icon, pending, refresh, machines, language = defaultDashboardLanguage }: {
  provider: Provider;
  machines?: Machine[];
  language?: DashboardLanguage;
  icon: ExperimentalProviderIconProps["provider"];
  pending: boolean;
  refresh: () => void;
}) {
  const url = usageUrl(provider);
  const t = dashboardText(language);
  const formats = dashboardFormats[language];
  const machineRows = new Map(machines?.map((machine) => [machine.id, machine]));
  for (const issue of provider.machineIssues ?? []) {
    machineRows.set(issue.id, { ...machineRows.get(issue.id), ...issue });
  }
  const errors = provider.machineIssues?.filter(({ status }) => isMachineIssueError(status)) ?? [];
  const { activeUntil, remainingDays } = provider.subscription ?? {};
  const showAccount = provider.updatedAt || (machines && provider.account?.email);
  return (
    <article className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-3 text-card-foreground" aria-busy={pending}>
      <div className="flex items-center gap-2">
        <h2 className="flex min-w-0 flex-1 items-center gap-2 font-semibold">
          <ProviderIcon providerKind="agent" provider={icon} className="size-5 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">
            {url ? (
              <a className="underline underline-offset-2" href={url} target="_blank" rel="noopener noreferrer">
                {provider.name}
              </a>
            ) : provider.name}
          </span>
        </h2>
        {pending ? (
          <span role="status" className="inline-flex shrink-0 items-center gap-2 text-sm text-muted-foreground">
            <span aria-hidden="true" className="size-3 animate-spin rounded-full border border-current border-r-transparent" />
            {t("refreshing")}
          </span>
        ) : (
          <button type="button" className={`${buttonClass} shrink-0`}
            aria-label={t("refreshProvider").replace("{provider}", () => provider.accountId ? `${provider.name} · ${provider.account?.email}` : provider.name)} onClick={refresh}>
            {t("refresh")}
          </button>
        )}
      </div>
      {provider.error && <p role="alert" className="break-words text-sm text-destructive">{localizeProviderText(provider.error, language)}</p>}
      {provider.accountError && <p role="alert" className="text-sm text-destructive">{localizeProviderText(provider.accountError, language)}</p>}
      {errors.length > 0 && <MachineErrors errors={errors} t={t} provider={provider.name} />}
      {provider.accounts?.length === 0 && !pending && <p className="text-sm text-muted-foreground">{t("noActiveAccounts")}</p>}
      {(showAccount || machineRows.size > 0) && (
        <dl className="grid gap-x-3 gap-y-1 break-words text-sm" style={{ gridTemplateColumns: "auto minmax(0, 1fr)" }}>
          {showAccount && (
            <>
              <dt className="text-muted-foreground">{provider.account?.identityKind === "account" ? t("account") : t("email")}</dt><dd>{provider.account?.email ?? t("unknown")}</dd>
              <dt className="text-muted-foreground">{t("plan")}</dt><dd>{provider.account?.plan ?? t("unknown")}</dd>
              {activeUntil && (
                <>
                  <dt className="text-muted-foreground">{t("subscriptionExpiry")}</dt>
                  <dd>
                    {calendarDate(activeUntil, t, formats)}
                    {remainingDays != null && ` · ${t("subscriptionDaysRemaining").replace("{days}", formats.number.format(remainingDays))}`}
                  </dd>
                </>
              )}
            </>
          )}
          {machineRows.size > 0 && (
            <>
              <dt className="mt-1.5 text-muted-foreground">{t("machines")}</dt>
              <dd className="mt-1.5">
                {[...machineRows.values()].map(({ id, name, status }, index) => {
                  const label = t(machineStatuses[status]);
                  const color = status === "active" ? "bg-green-600 dark:bg-green-400"
                    : isMachineIssueError(status) ? "bg-destructive" : "bg-muted-foreground";
                  return (
                    <Fragment key={id}>
                      {index > 0 && t("machineSeparator")}
                      <span role="img" aria-label={label} title={label} className={`me-1.5 inline-block size-2 rounded-full align-middle ${color}`} />
                      <span>{name}</span>
                    </Fragment>
                  );
                })}
              </dd>
            </>
          )}
          {provider.updatedAt && <><dt className="text-muted-foreground">{t("updated")}</dt><dd>{date(provider.updatedAt, t, formats)}</dd></>}
        </dl>
      )}
      {showAccount && (
        <>
          {provider.limits?.length === 0 && <p className="text-sm text-muted-foreground">{t("noWindows")}</p>}
          {provider.limits?.map((group, index) => (
            <section key={index} className="space-y-1">
              <h3 className="break-words text-sm font-medium">{group.name}</h3>
              <ul className="space-y-1">
                {[...group.windows].sort((a, b) => windowSortDuration(a) - windowSortDuration(b)).map((window, index) => (
                  <Window key={index} window={window} language={language} t={t} formats={formats} />
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
      {provider.id === "codex" && <Reset key={provider.accountId ?? provider.account?.email} provider={provider} refresh={refresh} t={t} formats={formats} />}
    </article>
  );
}
