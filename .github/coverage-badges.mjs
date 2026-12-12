import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [outputDir] = process.argv.slice(2);
const typescript = JSON.parse(readFileSync('coverage/typescript/coverage-summary.json', 'utf8'));
const rust = JSON.parse(readFileSync('coverage/rust.json', 'utf8'));
const tsLines = typescript.total.lines;
const rustLines = rust.data[0].totals.lines;
const modules = [
  { id: 'typescript', label: 'TypeScript', covered: tsLines.covered, total: tsLines.total, percentage: tsLines.pct },
  { id: 'rust', label: 'Rust', covered: rustLines.covered, total: rustLines.count, percentage: rustLines.percent },
];

const rows = modules.map(({ id, label, covered, total, percentage }) => {
  if (!Number.isSafeInteger(covered) || !Number.isSafeInteger(total) || total <= 0 || covered < 0 || covered > total ||
      !Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
    throw new Error(`Invalid line coverage for ${label}: ${covered}/${total} (${percentage}%)`);
  }
  const percent = `${percentage.toFixed(2)}%`;
  writeFileSync(join(outputDir, `${id}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" width="172" height="20" role="img" aria-label="${label}: ${percent}">
  <title>${label}: ${percent} (${covered}/${total} lines)</title>
  <rect width="172" height="20" rx="3" fill="#374151"/>
  <path d="M108 0h61a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3h-61z" fill="#0369a1"/>
  <g fill="#fff" font-family="Verdana, sans-serif" font-size="11" text-anchor="middle">
    <text x="54" y="14">${label}</text>
    <text x="140" y="14">${percent}</text>
  </g>
</svg>
`);
  return `| ${label} | ${covered} / ${total} | ${percent} |`;
});

const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SHA } = process.env;
const provenance = GITHUB_RUN_ID
  ? `[Отчёты GitHub Actions](${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}) для коммита \`${GITHUB_SHA}\`.`
  : 'Локальный прогон. Базовые значения CI появятся после первого успешного прогона основной ветки.';

writeFileSync(join(outputDir, 'latest.md'), [
  '# Покрытие строк',
  '',
  provenance,
  '',
  '| Модуль | Покрытые строки | Покрытие |',
  '| --- | ---: | ---: |',
  ...rows,
  '',
].join('\n'));
