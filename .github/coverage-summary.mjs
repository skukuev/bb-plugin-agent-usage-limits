import { modules } from './coverage-metrics.mjs';

const rows = modules.map(({ label, covered, total, percentage }) => {
  const percent = `${percentage.toFixed(2)}%`;
  return `| ${label} | ${covered} / ${total} | ${percent} |`;
});

process.stdout.write([
  '## Покрытие строк',
  '',
  '| Модуль | Покрытые строки | Покрытие |',
  '| --- | ---: | ---: |',
  ...rows,
  '',
].join('\n'));
