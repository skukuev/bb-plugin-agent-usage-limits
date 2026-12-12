import { readFileSync } from 'node:fs';

const typescript = JSON.parse(readFileSync('coverage/typescript/coverage-summary.json', 'utf8'));
const rust = JSON.parse(readFileSync('coverage/rust.json', 'utf8'));
const tsLines = typescript.total.lines;
const rustLines = rust.data[0].totals.lines;
const modules = [
  { label: 'TypeScript', covered: tsLines.covered, total: tsLines.total, percentage: tsLines.pct },
  { label: 'Rust', covered: rustLines.covered, total: rustLines.count, percentage: rustLines.percent },
];

const rows = modules.map(({ label, covered, total, percentage }) => {
  if (!Number.isSafeInteger(covered) || !Number.isSafeInteger(total) || total <= 0 || covered < 0 || covered > total ||
      !Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
    throw new Error(`Invalid line coverage for ${label}: ${covered}/${total} (${percentage}%)`);
  }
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
