import { mkdirSync, writeFileSync } from 'node:fs';
import { modules } from './coverage-metrics.mjs';

mkdirSync('coverage/badges', { recursive: true });

for (const { label, percentage } of modules) {
  const title = `${label} coverage`;
  const value = `${percentage.toFixed(2)}%`;
  const titleWidth = title.length * 7 + 12;
  const valueWidth = value.length * 7 + 12;
  const width = titleWidth + valueWidth;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" role="img" aria-label="${title}: ${value}">
  <title>${title}: ${value}</title>
  <rect width="${width}" height="20" rx="3" fill="#414b57"/>
  <path d="M${titleWidth} 0H${width - 3}Q${width} 0 ${width} 3V17Q${width} 20 ${width - 3} 20H${titleWidth}Z" fill="#176b9e"/>
  <g fill="#fff" text-anchor="middle" font-family="Verdana, sans-serif" font-size="11">
    <text x="${titleWidth / 2}" y="14">${title}</text>
    <text x="${titleWidth + valueWidth / 2}" y="14">${value}</text>
  </g>
</svg>\n`;
  writeFileSync(`coverage/badges/${label.toLowerCase()}.svg`, svg);
}
