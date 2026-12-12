import type { DashboardLanguage } from "../limits-client";

const english = {
  "Лимиты провайдеров": "Provider usage limits",
  "Загрузка провайдеров": "Loading providers",
  "Все провайдеры выключены.": "All providers are disabled.",
  "Открыть настройки": "Open settings",
  "Неизвестно": "Unknown",
  "дн": "d",
  "ч": "h",
  "мин": "min",
  "нед": "wk",
  "запр.": "requests",
  "Окно": "Window",
  "Осталось": "Remaining",
  "Остаток лимита": "Remaining quota",
  "Сброс": "Resets",
  "Использовано Kimi Code": "Kimi Code usage",
  "Сброс применён.": "Reset applied.",
  "Этот сброс уже был применён.": "This reset was already applied.",
  "Сейчас нет лимитов для сброса.": "There are no limits to reset right now.",
  "Доступные сбросы закончились.": "No resets are available.",
  "Сбросить лимиты Codex?": "Reset Codex limits?",
  "Результат действия неизвестен. Повтор использует тот же запрос.": "The result is unknown. Retrying uses the same reset request.",
  "Доступно сбросов": "Resets available",
  "Срок действия": "Expires",
  "Выполняется сброс": "Resetting",
  "Сбросить": "Reset",
  "Обновление": "Refreshing",
  "Обновить лимиты": "Refresh limits for",
  "Обновить": "Refresh",
  "Почта": "Email",
  "Тариф": "Plan",
  "Обновлено": "Updated",
  "Нет данных об окнах лимитов.": "No quota windows are available.",
};

export function dashboardText(language: DashboardLanguage) {
  return (text: keyof typeof english) => language === "en" ? english[text] : text;
}

export type DashboardText = ReturnType<typeof dashboardText>;

function formats(language: DashboardLanguage) {
  return {
    date: new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }),
    percent: new Intl.NumberFormat(language, { style: "percent", maximumFractionDigits: 1 }),
    number: new Intl.NumberFormat(language),
  };
}

export const dashboardFormats = { ru: formats("ru"), en: formats("en") };
