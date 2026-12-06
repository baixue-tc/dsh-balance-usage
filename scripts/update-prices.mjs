/**
 * Sync prices.json from the official DeepSeek pricing page.
 *
 * Reads the page's markdown table (the site publishes a .md variant next to
 * each page), extracts the peak and off-peak rates for deepseek-flash and
 * deepseek-v4-pro, and rewrites prices.json only when a rate changed.
 *
 * Set PRICING_FILE to parse a local copy instead of fetching the page.
 */
import { readFile, writeFile } from 'node:fs/promises';

const SOURCE_PAGE = 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/';
const SOURCE_MARKDOWN = 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing.md';
const TARGET = new URL('../prices.json', import.meta.url);
const MODELS = ['deepseek-flash', 'deepseek-v4-pro'];

function parseRate(text) {
  const match = String(text).replace(/,/g, '').match(/[0-9]+(?:\.[0-9]+)?/);
  if (match === null) throw new Error('no number in price cell: ' + JSON.stringify(text));
  return Number(match[0]);
}

/** Parse the six price rows of the model table. */
export function parsePricing(markdown) {
  const table = new Map();
  for (const line of markdown.split(/\r?\n/)) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').map(cell => cell.trim());
    if (cells.length < 7) continue;
    if (cells[1] !== '价格(2)') continue;
    const category = cells[2];
    const period = cells[3];
    let kind;
    if (category.includes('缓存命中')) kind = 'hit';
    else if (category.includes('缓存未命中')) kind = 'miss';
    else if (category.includes('输出')) kind = 'output';
    else continue;
    const when = period.includes('高峰') ? 'peak' : period.includes('空闲') ? 'offPeak' : undefined;
    if (when === undefined) continue;
    table.set(when + '.' + kind, [parseRate(cells[4]), parseRate(cells[5])]);
  }
  const models = {};
  for (const [index, id] of MODELS.entries()) {
    const peak = {};
    const offPeak = {};
    for (const kind of ['hit', 'miss', 'output']) {
      const pair = table.get('peak.' + kind);
      if (pair === undefined) throw new Error('missing peak ' + kind + ' row for ' + id);
      peak[kind] = pair[index];
    }
    for (const kind of ['hit', 'miss', 'output']) {
      const pair = table.get('offPeak.' + kind);
      if (pair !== undefined) offPeak[kind] = pair[index];
    }
    models[id] = { peak };
    if (Object.keys(offPeak).length === 3) models[id].offPeak = offPeak;
  }
  return models;
}

async function loadMarkdown() {
  if (process.env.PRICING_FILE !== undefined && process.env.PRICING_FILE !== '') {
    return readFile(process.env.PRICING_FILE, 'utf8');
  }
  const response = await fetch(SOURCE_MARKDOWN, {
    headers: { 'user-agent': 'dsh-balance-usage price sync' },
  });
  if (!response.ok) throw new Error('official pricing page: HTTP ' + response.status);
  return response.text();
}

async function main() {
  const markdown = await loadMarkdown();
  const models = parsePricing(markdown);
  let previous;
  try {
    previous = JSON.parse(await readFile(TARGET, 'utf8'));
  } catch {
    previous = undefined;
  }
  const changed = previous === undefined
    || JSON.stringify(previous.models) !== JSON.stringify(models);
  if (!changed) {
    console.log('prices unchanged');
    return;
  }
  const next = {
    updatedAt: new Date().toISOString(),
    source: SOURCE_PAGE,
    unit: 'CNY per 1M tokens',
    models,
  };
  await writeFile(TARGET, JSON.stringify(next, null, 2) + '\n');
  console.log('prices updated: ' + JSON.stringify(models));
}

main().catch((error) => {
  console.error(error && error.message ? error.message : error);
  process.exitCode = 1;
});
