import { experimental_ProviderIcon as ProviderIcon, type ExperimentalProviderIconProps } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import { buttonClass, request, type LimitWindow, type Provider } from "../limits-client";

const dateFormat = new Intl.DateTimeFormat("ru", { dateStyle: "medium", timeStyle: "short" });
const percentFormat = new Intl.NumberFormat("ru", { style: "percent", maximumFractionDigits: 1 });
const numberFormat = new Intl.NumberFormat("ru");

function timestamp(value?: number | string | null) {
  if (value == null) return NaN;
  return new Date(typeof value === "number" ? value * 1000 : value).getTime();
}

function date(value?: number | string | null) {
  const time = timestamp(value);
  return Number.isNaN(time) ? "Неизвестно" : dateFormat.format(time);
}

function timeUntilReset(value: LimitWindow["resetsAt"]) {
  const time = timestamp(value);
  if (Number.isNaN(time)) return null;
  const minutes = Math.max(0, Math.floor((time - Date.now()) / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  if (days > 0) return `${days} дн ${hours} ч`;
  if (hours > 0) return `${hours} ч ${minutes % 60} мин`;
  return `${minutes} мин`;
}

function duration(window: LimitWindow) {
  if (window.label) return window.label;
  const minutes = window.durationMins;
  if (!minutes) return "Неизвестно";
  if (minutes % 10080 === 0) return `${minutes / 10080} нед`;
  if (minutes % 1440 === 0) return `${minutes / 1440} дн`;
  if (minutes % 60 === 0) return `${minutes / 60} ч`;
  return `${minutes} мин`;
}

function Window({ window }: { window: LimitWindow }) {
  const rawPercent = window.remainingPercent ?? (window.usedPercent == null ? null : 100 - window.usedPercent);
  const percent = rawPercent != null && Number.isFinite(rawPercent)
    ? Math.min(100, Math.max(0, rawPercent)) : null;
  const remaining = percent == null
    ? window.remainingCount == null ? "Неизвестно" : `${numberFormat.format(window.remainingCount)} запр.`
    : percentFormat.format(percent / 100);
  const untilReset = timeUntilReset(window.resetsAt);
  return (
    <li className="rounded-md border border-border p-2 text-sm">
      <div className="flex flex-wrap justify-between gap-x-3">
        <span>Окно · {duration(window)}</span>
        <strong>Осталось {remaining}{untilReset && ` · ${untilReset}`}</strong>
      </div>
      {percent != null && (
        <div role="meter" aria-label="Остаток лимита" aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={percent} aria-valuetext={remaining}
          className="my-1 h-1.5 overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full"
            style={{ width: `${percent}%`, backgroundColor: "var(--usage-limit-fill, var(--foreground))" }} />
        </div>
      )}
      <p className="text-muted-foreground">Сброс {date(window.resetsAt)}</p>
      {window.codeUsedPercent != null && (
        <p className="text-muted-foreground">Использовано Kimi Code {percentFormat.format(window.codeUsedPercent / 100)}</p>
      )}
    </li>
  );
}

const resetOutcomes: Record<string, string> = {
  reset: "Сброс применён.",
  alreadyRedeemed: "Этот сброс уже был применён.",
  nothingToReset: "Сейчас нет лимитов для сброса.",
  noCredit: "Доступные сбросы закончились.",
};

function Reset({ provider, refresh }: { provider: Provider; refresh: () => void }) {
  const [resetting, setResetting] = useState(false);
  const [key, setKey] = useState<string>();
  const [status, setStatus] = useState("");
  const resets = provider.resets;

  async function reset() {
    if (!key && !window.confirm("Сбросить лимиты Codex?")) return;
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
      setStatus(resetOutcomes[result.outcome] ?? result.outcome);
    } catch {
      setStatus("Результат действия неизвестен. Повтор использует тот же запрос.");
    } finally {
      setResetting(false);
      refresh();
    }
  }

  return (
    <div className="space-y-1 text-sm">
      {resets && <p>Доступно сбросов: {resets.availableCount}</p>}
      {resets?.credits.map((reset, index) => (
        <p key={index} className="text-muted-foreground">Срок действия: {date(reset.expiresAt)}</p>
      ))}
      {(key || (resets != null && resets.availableCount > 0)) && (
        <button type="button" className={buttonClass} disabled={resetting || (!key && !!provider.error)} onClick={() => void reset()}>
          {resetting ? "Выполняется сброс" : "Сбросить"}
        </button>
      )}
      {status && <p role="status">{status}</p>}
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

export function ProviderCard({ provider, icon, pending, refresh }: {
  provider: Provider;
  icon: ExperimentalProviderIconProps["provider"];
  pending: boolean;
  refresh: () => void;
}) {
  const url = usageUrl(provider);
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
            Обновление
          </span>
        ) : (
          <button type="button" className={buttonClass}
            aria-label={`Обновить лимиты ${provider.name}`} onClick={refresh}>
            Обновить
          </button>
        )}
      </div>
      {provider.error && <p role="alert" className="break-words text-sm text-destructive">{provider.error}</p>}
      {provider.accountError && <p role="alert" className="text-sm text-destructive">{provider.accountError}</p>}
      {provider.updatedAt && (
        <>
          <dl className="grid gap-x-3 gap-y-1 break-words text-sm" style={{ gridTemplateColumns: "auto minmax(0, 1fr)" }}>
            <dt className="text-muted-foreground">Почта</dt><dd>{provider.account?.email ?? "Неизвестно"}</dd>
            <dt className="text-muted-foreground">Тариф</dt><dd>{provider.account?.plan ?? "Неизвестно"}</dd>
            <dt className="text-muted-foreground">Обновлено</dt><dd>{date(provider.updatedAt)}</dd>
          </dl>
          {provider.limits?.length === 0 && <p className="text-sm text-muted-foreground">Нет данных об окнах лимитов.</p>}
          {provider.limits?.map((group, index) => (
            <section key={index} className="space-y-1">
              <h3 className="break-words text-sm font-medium">{group.name}</h3>
              <ul className="space-y-1">{group.windows.map((window, index) => <Window key={index} window={window} />)}</ul>
            </section>
          ))}
        </>
      )}
      {provider.id === "codex" && <Reset key={provider.account?.email} provider={provider} refresh={refresh} />}
    </article>
  );
}
