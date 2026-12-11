const statusLine = document.querySelector('#status');
const refreshButton = document.querySelector('#refresh');
const resetsPanel = document.querySelector('#resets');
const resetButton = document.querySelector('#consume-reset');
const resetResult = document.querySelector('#reset-result');
const percent = new Intl.NumberFormat('ru', { style: 'percent', maximumFractionDigits: 1 });
const dateTime = new Intl.DateTimeFormat('ru', { dateStyle: 'medium', timeStyle: 'short' });
const resetTime = new Intl.DateTimeFormat('ru', {
  day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZoneName: 'short',
});

let updatedAt;
let availableResets = 0;
let snapshotReady = false;
let pendingReset;

const resetOutcomes = {
  reset: 'Сброс применён.',
  alreadyRedeemed: 'Этот сброс уже был применён.',
  nothingToReset: 'Сейчас нет окна, которое можно сбросить досрочно.',
  noCredit: 'Доступные сбросы закончились.',
};

function followBbTheme() {
  const frame = window.frameElement;
  if (!frame) return;

  const host = frame.ownerDocument;
  const root = document.documentElement;
  const tokens = {
    '--dashboard-background': '--background',
    '--dashboard-text': '--foreground',
    '--surface': '--secondary',
    '--secondary': '--muted-foreground',
    '--border': '--border',
    '--hover': '--muted',
    '--track': '--input',
    '--font': '--font-sans',
    '--radius': '--radius',
  };

  function applyTheme() {
    const palette = host.defaultView.getComputedStyle(frame);
    if (!palette.getPropertyValue('--background').trim()) return;

    for (const [target, source] of Object.entries(tokens)) {
      root.style.setProperty(target, palette.getPropertyValue(source).trim());
    }
    root.dataset.bbScheme = palette.colorScheme === 'dark' ? 'dark' : 'light';
  }

  const observer = new MutationObserver(applyTheme);

  function start() {
    observer.observe(host.documentElement, { attributeFilter: ['class', 'style'] });
    observer.observe(host.head, { childList: true, characterData: true, subtree: true });
    applyTheme();
  }

  window.addEventListener('pagehide', () => observer.disconnect());
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) start();
  });
  start();
}

function windowLabel({ durationMins, label, name }) {
  if (label) return label;
  if (!durationMins) return name === 'primary' ? 'Основное окно' : 'Дополнительное окно';
  if (durationMins % 1440 === 0) return `Окно · ${durationMins / 1440} дн.`;
  if (durationMins % 60 === 0) return `Окно · ${durationMins / 60} ч`;
  return `Окно · ${durationMins} мин`;
}

function resetDate(value) {
  if (!value) return null;
  const date = new Date(typeof value === 'number' ? value * 1000 : value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function render({ limits, id, name }) {
  const limitsPanel = document.querySelector(`#${id}-limits`);
  const buckets = limits.map((bucket) => {
    const section = document.querySelector('#bucket').content.firstElementChild.cloneNode(true);
    section.querySelector('h3').textContent = bucket.name;
    section.querySelector('h3').hidden = limits.length === 1 && id !== 'agy';
    for (const window of bucket.windows) {
      const card = document.querySelector('#window').content.firstElementChild.cloneNode(true);
      const label = windowLabel(window);
      const resetsAt = resetDate(window.resetsAt);
      card.querySelector('h4').textContent = label;
      const meter = card.querySelector('meter');
      const used = card.querySelector('.used');
      const value = card.querySelector('strong');
      if (Number.isFinite(window.remainingCount)) {
        value.textContent = window.remainingCount.toLocaleString('ru');
        meter.hidden = true;
        used.hidden = true;
      } else {
        const remaining = Math.max(0, Math.min(100, 100 - window.usedPercent));
        value.textContent = percent.format(remaining / 100);
        meter.value = remaining;
        meter.setAttribute('aria-label', `Остаток · ${label}`);
        used.textContent = `Использовано ${percent.format(window.usedPercent / 100)}`;
      }
      card.querySelector('.reset').textContent = resetsAt
        ? `Сброс ${resetTime.format(resetsAt)}`
        : 'Время сброса неизвестно';
      if (Number.isFinite(window.codeUsedPercent)) {
        const breakdown = card.querySelector('.breakdown');
        breakdown.textContent = `В том числе Kimi Code: использовано ${percent.format(window.codeUsedPercent / 100)}`;
        breakdown.hidden = false;
      }
      section.querySelector('.windows').append(card);
    }
    return section;
  });
  limitsPanel.replaceChildren(...buckets);
  if (limits.length === 0) {
    limitsPanel.textContent = `${name} не вернул данные по окнам лимитов.`;
  }
}

function renderAccount(provider) {
  const panel = document.querySelector(`#provider-${provider.id} .account`);
  const list = panel.querySelector('dl');
  const errorLine = panel.querySelector('.account-error');
  const account = provider.account || {};
  let fields;

  if (provider.id === 'codex') {
    fields = [
      ['Способ входа', ({
        chatgpt: 'ChatGPT',
        apiKey: 'Ключ API',
        amazonBedrock: 'Amazon Bedrock',
        gcp: 'Google Cloud',
      })[account.type] ?? 'Недоступен'],
      ['Почта для входа', account.email || 'Недоступна'],
      ['Тариф', account.plan],
    ];
  } else if (provider.id === 'agy') {
    fields = [
      ['Почта', account.email],
      ['Тариф', account.plan],
    ];
  } else {
    fields = [
      ['Имя', account.name],
      ['Логин', account.login],
      ['Почта', account.email],
      ['Тариф', account.plan],
      ['Статус', account.status],
      ['Регион', account.region],
      ['Телефон', account.phone],
      ['ID пользователя', account.userId],
      ['О себе', account.bio],
      ['Зарегистрирована', resetDate(account.createdAt) ? dateTime.format(resetDate(account.createdAt)) : null],
      ['Последний вход', resetDate(account.lastLoginAt) ? dateTime.format(resetDate(account.lastLoginAt)) : null],
    ];
  }

  const items = fields.filter(([, value]) => value).map(([label, value]) => {
    const row = document.createElement('div');
    const term = document.createElement('dt');
    const description = document.createElement('dd');
    term.textContent = label;
    description.textContent = value;
    row.append(term, description);
    return row;
  });
  list.replaceChildren(...items);
  errorLine.textContent = provider.accountError || '';
  errorLine.hidden = !provider.accountError;
  panel.hidden = items.length === 0 && !provider.accountError;
}

function renderResets(resets) {
  availableResets = resets?.availableCount ?? 0;
  document.querySelector('#reset-count').textContent = resets
    ? `Доступно: ${availableResets}`
    : 'Codex не предоставил данные о доступных сбросах.';
  const list = document.querySelector('#reset-credits');
  const items = (resets?.credits ?? []).map(({ expiresAt }) => {
    const item = document.createElement('li');
    const date = resetDate(expiresAt);
    item.textContent = date ? `Действует до ${resetTime.format(date)}` : 'Срок действия не указан';
    return item;
  });
  list.replaceChildren(...items);
  list.hidden = items.length === 0;
  resetsPanel.hidden = false;
}

function renderProvider(provider) {
  const section = document.querySelector(`#provider-${provider.id}`);
  const toggle = document.querySelector(`#toggle-${provider.id}`);
  toggle.checked = provider.enabled !== false;
  toggle.closest('.switch').querySelector('.switch-label').textContent =
    toggle.checked ? 'Адаптер включён' : 'Адаптер отключён';
  const errorLine = section.querySelector('.provider-error');

  if (provider.enabled === false) {
    errorLine.textContent = '';
    errorLine.hidden = true;
    const note = document.createElement('p');
    note.className = 'provider-disabled';
    note.textContent = 'Адаптер отключён. Запросы к провайдеру не выполняются.';
    document.querySelector(`#${provider.id}-limits`).replaceChildren(note);
    section.querySelector('.account').hidden = true;
    if (provider.id === 'codex') {
      availableResets = 0;
      snapshotReady = false;
      resetsPanel.hidden = true;
    }
    return;
  }

  errorLine.textContent = provider.error || '';
  errorLine.hidden = !provider.error;

  if (provider.error) {
    document.querySelector(`#${provider.id}-limits`).replaceChildren();
    section.querySelector('.account').hidden = true;
    if (provider.id === 'codex') {
      availableResets = 0;
      snapshotReady = false;
      resetsPanel.hidden = true;
    }
    return;
  }

  render(provider);
  renderAccount(provider);
  if (provider.id === 'codex') {
    renderResets(provider.resets);
    snapshotReady = true;
  }
}

function setBusy(busy) {
  refreshButton.disabled = busy;
  resetButton.hidden = availableResets === 0 && !pendingReset;
  resetButton.disabled = busy || (!snapshotReady && !pendingReset);
  resetButton.textContent = pendingReset ? 'Повторить запрос сброса' : 'Использовать сброс';
}

async function refresh() {
  if (refreshButton.disabled) return;
  setBusy(true);
  snapshotReady = false;
  try {
    const response = await fetch('./api/limits', { cache: 'no-store', signal: AbortSignal.timeout(60000) });
    const data = await response.json();
    if (!response.ok || data.error || !Array.isArray(data.providers)) {
      throw new Error(data.error || 'Сервис временно недоступен.');
    }
    for (const provider of data.providers) renderProvider(provider);
    updatedAt = new Date(data.updatedAt);
    const failed = data.providers.filter((provider) => provider.error);
    statusLine.classList.toggle('error', failed.length === data.providers.length);
    statusLine.textContent = `Обновлено ${dateTime.format(updatedAt)}`;
    if (failed.length > 0) statusLine.textContent += ` Недоступны: ${failed.map((provider) => provider.name).join(', ')}.`;
  } catch (error) {
    statusLine.classList.add('error');
    const message = error.name === 'TimeoutError' ? 'Сервис не ответил вовремя.'
      : error instanceof SyntaxError || error instanceof TypeError ? 'Связь с сервисом недоступна.'
      : error.message;
    statusLine.textContent = updatedAt
      ? `${message} Последние данные от ${dateTime.format(updatedAt)}.`
      : message;
  } finally {
    setBusy(false);
  }
}

async function resetLimits() {
  if (resetButton.hidden || resetButton.disabled) return;
  if (!pendingReset && !window.confirm('Использовать один доступный досрочный сброс лимитов Codex?')) return;

  pendingReset ??= crypto.randomUUID();
  setBusy(true);
  resetResult.hidden = true;
  let outcome;
  try {
    const response = await fetch('./api/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Codex-Reset-Id': pendingReset },
      body: '{}',
      signal: AbortSignal.timeout(20000),
    });
    const data = await response.json();
    if (!response.ok || !Object.hasOwn(resetOutcomes, data.outcome)) throw new Error();
    outcome = data.outcome;
    pendingReset = undefined;
    snapshotReady = false;
  } catch {
    resetResult.textContent = 'Результат сброса не подтверждён. Повторите тот же запрос.';
  } finally {
    resetResult.classList.toggle('error', !outcome);
    if (outcome) resetResult.textContent = resetOutcomes[outcome];
    resetResult.hidden = false;
    setBusy(false);
  }
  if (outcome) await refresh();
}

async function toggleProvider(id, input) {
  const enabled = input.checked;
  input.disabled = true;
  try {
    const response = await fetch('./api/providers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, enabled }),
      signal: AbortSignal.timeout(10000),
    });
    const data = await response.json();
    if (!response.ok || !data.providers) {
      throw new Error(data.error || 'Не удалось переключить адаптер.');
    }
    await refresh();
  } catch (error) {
    input.checked = !enabled;
    input.closest('.switch').querySelector('.switch-label').textContent =
      input.checked ? 'Адаптер включён' : 'Адаптер отключён';
    statusLine.classList.add('error');
    statusLine.textContent = error.message || 'Не удалось переключить адаптер.';
  } finally {
    input.disabled = false;
  }
}

followBbTheme();
refreshButton.addEventListener('click', refresh);
resetButton.addEventListener('click', resetLimits);
for (const input of document.querySelectorAll('.provider .switch input')) {
  input.addEventListener('change', () => toggleProvider(input.id.slice('toggle-'.length), input));
}
refresh();
