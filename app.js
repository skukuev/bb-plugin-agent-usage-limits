const statusLine = document.querySelector('#status');
const refreshButton = document.querySelector('#refresh');
const limitsPanel = document.querySelector('#limits');
const accountPanel = document.querySelector('#account');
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

function windowLabel({ durationMins, name }) {
  if (!durationMins) return name === 'primary' ? 'Основное окно' : 'Дополнительное окно';
  if (durationMins % 1440 === 0) return `Окно · ${durationMins / 1440} дн.`;
  if (durationMins % 60 === 0) return `Окно · ${durationMins / 60} ч`;
  return `Окно · ${durationMins} мин`;
}

function render(limits) {
  const buckets = limits.map((bucket) => {
    const section = document.querySelector('#bucket').content.firstElementChild.cloneNode(true);
    section.querySelector('h2').textContent = bucket.name;
    for (const window of bucket.windows) {
      const card = document.querySelector('#window').content.firstElementChild.cloneNode(true);
      const label = windowLabel(window);
      const remaining = Math.max(0, Math.min(100, 100 - window.usedPercent));
      card.querySelector('h3').textContent = label;
      card.querySelector('strong').textContent = percent.format(remaining / 100);
      card.querySelector('meter').value = remaining;
      card.querySelector('meter').setAttribute('aria-label', `Остаток · ${label}`);
      card.querySelector('.used').textContent = `Использовано ${percent.format(window.usedPercent / 100)}`;
      card.querySelector('.reset').textContent = window.resetsAt
        ? `Сброс ${resetTime.format(window.resetsAt * 1000)}`
        : 'Время сброса неизвестно';
      section.querySelector('.windows').append(card);
    }
    return section;
  });
  limitsPanel.replaceChildren(...buckets);
}

function renderAccount(account) {
  document.querySelector('#account-type').textContent = ({
    chatgpt: 'ChatGPT',
    apiKey: 'Ключ API',
    amazonBedrock: 'Amazon Bedrock',
    gcp: 'Google Cloud',
  })[account?.type] ?? 'Недоступен';
  document.querySelector('#account-email').textContent = account?.email || 'Недоступна';
  accountPanel.hidden = false;
}

function renderResets(resets) {
  availableResets = resets?.availableCount ?? 0;
  document.querySelector('#reset-count').textContent = resets
    ? `Доступно: ${availableResets}`
    : 'Codex не предоставил данные о доступных сбросах.';
  const list = document.querySelector('#reset-credits');
  const items = (resets?.credits ?? []).map(({ expiresAt }) => {
    const item = document.createElement('li');
    item.textContent = expiresAt ? `Действует до ${resetTime.format(expiresAt * 1000)}` : 'Срок действия не указан';
    return item;
  });
  list.replaceChildren(...items);
  list.hidden = items.length === 0;
  resetsPanel.hidden = false;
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
    const response = await fetch('./api/limits', { cache: 'no-store', signal: AbortSignal.timeout(20000) });
    const data = await response.json();
    if (!response.ok || data.error) throw new Error(data.error || 'Сервис временно недоступен.');
    render(data.limits);
    if (data.limits.length === 0) limitsPanel.textContent = 'Codex не вернул данные по окнам лимитов.';
    renderAccount(data.account);
    renderResets(data.resets);
    updatedAt = new Date(data.updatedAt);
    snapshotReady = true;
    statusLine.classList.remove('error');
    statusLine.textContent = `Обновлено ${dateTime.format(updatedAt)}`;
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

followBbTheme();
refreshButton.addEventListener('click', refresh);
resetButton.addEventListener('click', resetLimits);
refresh();
