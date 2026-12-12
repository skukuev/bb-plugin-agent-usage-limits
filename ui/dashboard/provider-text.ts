import type { DashboardLanguage } from "../limits-client";

const english = new Map([
  ["5 ч", "5 h"],
  ["1 нед", "1 wk"],
  ["1 мес", "1 mo"],
  ["Неизвестно", "Unknown"],
  ["Antigravity CLI не вернул квоты. Проверьте вход через Google Account и agy usage --json.",
    "Antigravity CLI returned no quotas. Check your Google Account sign-in and run agy usage --json."],
  ["Antigravity CLI не вернул группы лимитов.", "Antigravity CLI returned no quota groups."],
  ["Antigravity CLI не сообщил тариф.", "Antigravity CLI did not report the plan."],
  ["Antigravity CLI не сообщил почту.", "Antigravity CLI did not report the email address."],
  ["Antigravity CLI не сообщил почту и тариф.", "Antigravity CLI did not report the email address or plan."],
  ["Ожидался путь к профилю Antigravity.", "Expected a path to the Antigravity profile."],
  ["Kimi Code не запустил локальный сервер.", "Kimi Code failed to start the local server."],
  ["Kimi Code не передал адрес сервера.", "Kimi Code did not provide the server address."],
  ["Kimi Code вернул некорректный адрес локального сервера.", "Kimi Code returned an invalid local server address."],
  ["Kimi Code не передал ключ локального сервера.", "Kimi Code did not provide the local server key."],
  ["Kimi Code не ответил за 15 секунд.", "Kimi Code did not respond within 15 seconds."],
  ["Kimi Code не вернул почту или тариф.", "Kimi Code did not return the email address or plan."],
  ["Выполните вход в Kimi Code командой kimi login.", "Sign in to Kimi Code with kimi login."],
  ["Локальный сервер Kimi Code не подтвердил запрос.", "The Kimi Code local server did not confirm the request."],
  ["Локальный сервер Kimi Code не вернул данные.", "The Kimi Code local server returned no data."],
  ["Некорректное значение квоты Kimi Code.", "Kimi Code returned an invalid quota value."],
  ["Kimi Code не вернул учётную запись.", "Kimi Code did not return an account."],
  ["Вход в ChatGPT недоступен для Codex на этом хосте.", "ChatGPT sign-in is unavailable for Codex on this host."],
  ["Codex не передал почту.", "Codex did not provide an email address."],
  ["Codex не передал тариф.", "Codex did not provide a plan."],
  ["Codex не ответил за 15 секунд.", "Codex did not respond within 15 seconds."],
  ["Codex не вернул результат.", "Codex returned no result."],
  ["Не удалось сохранить снимок.", "Could not save the snapshot."],
  ["Истекло время ожидания CLI.", "The CLI timed out."],
  ["Обновление отменено.", "The refresh was canceled."],
  ["CLI завершился до ответа.", "The CLI exited before responding."],
  ["Провайдер не найден.", "Provider not found."],
]);

export function localizeProviderText(text: string, language: DashboardLanguage) {
  if (language === "ru") {
    return text === "The dashboard server is unavailable." ? "Сервер дашборда недоступен."
      : text === "Data is unavailable." ? "Данные недоступны." : text;
  }
  const codexMethod = /^Codex вернул ошибку при вызове (.+)\.$/.exec(text);
  if (codexMethod) return `Codex returned an error while calling ${codexMethod[1]}.`;
  return english.get(text) ?? text;
}
