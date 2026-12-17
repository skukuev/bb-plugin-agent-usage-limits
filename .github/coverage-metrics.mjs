import { readFileSync } from 'node:fs';

const typescript = JSON.parse(readFileSync('coverage/typescript/coverage-summary.json', 'utf8'));
const tsLines = typescript.total.lines;
export const modules = [
  { label: 'TypeScript', covered: tsLines.covered, total: tsLines.total, percentage: tsLines.pct },
];

for (const { label, covered, total, percentage } of modules) {
  if (!Number.isSafeInteger(covered) || !Number.isSafeInteger(total) || total <= 0 || covered < 0 || covered > total ||
      !Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
    throw new Error(`Invalid line coverage for ${label}: ${covered}/${total} (${percentage}%)`);
  }
}
