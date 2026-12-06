/**
 * Host half of the balance-usage bundle.
 *
 * Serves the signed-in account's balance and the official DeepSeek price table
 * to the browser widget over a loopback-only, CORS-open route:
 *
 *   GET http://<host>/dsh-balance-usage/state?locale=zh-CN&tz=28800
 *
 * The Host performs both reads: the account balance through the account
 * service, and the price table through the official pricing page's Markdown
 * (the page itself is not CORS-accessible to the browser).
 */
const PRICING_MARKDOWN = 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing.md';
const ROUTE = '/dsh-balance-usage';
const PRICE_TTL_MS = 24 * 60 * 60 * 1000;
const PRICE_RETRY_MS = 30 * 60 * 1000;
const BALANCE_TTL_MS = 5 * 1000;
const MODELS = ['deepseek-flash', 'deepseek-v4-pro'];

let priceCache = { at: 0, models: undefined, error: undefined };
let pricePending;
let priceRetryAt = 0;
let balanceCache = { at: 0, value: undefined, error: undefined };
let balancePending;

function parseRate(text) {
  const match = String(text).replace(/,/g, '').match(/[0-9]+(?:\.[0-9]+)?/);
  if (match === null) throw new Error('no number in price cell: ' + JSON.stringify(text));
  return Number(match[0]);
}

/** Parse the six price rows of the official model table. */
function parsePricing(markdown) {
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
    const entry = {};
    for (const when of ['peak', 'offPeak']) {
      const rates = {};
      for (const kind of ['hit', 'miss', 'output']) {
        const pair = table.get(when + '.' + kind);
        if (pair === undefined) continue;
        rates[kind] = pair[index];
      }
      if (Object.keys(rates).length === 3) entry[when] = rates;
    }
    if (entry.peak === undefined) throw new Error('missing peak prices for ' + id);
    models[id] = entry;
  }
  return models;
}

async function readPrices() {
  if (priceCache.models !== undefined && Date.now() - priceCache.at < PRICE_TTL_MS) return priceCache;
  // After a failed fetch, wait before touching the official page again.
  if (Date.now() < priceRetryAt) throw new Error(priceCache.error || 'pricing retry pending');
  if (pricePending === undefined) {
    pricePending = (async () => {
      try {
        if (typeof fetch !== 'function') throw new Error('fetch unavailable');
        const response = await fetch(PRICING_MARKDOWN, { headers: { 'user-agent': 'dsh-balance-usage' } });
        if (!response.ok) throw new Error('pricing HTTP ' + response.status);
        const models = parsePricing(await response.text());
        priceCache = { at: Date.now(), models, error: undefined };
        priceRetryAt = 0;
      } catch (error) {
        priceCache = { at: priceCache.at, models: priceCache.models, error: String((error && error.message) || error) };
        priceRetryAt = Date.now() + PRICE_RETRY_MS;
        throw error;
      } finally {
        pricePending = undefined;
      }
    })();
  }
  await pricePending;
  return priceCache;
}

async function readBalance(ctx, locale, timezoneOffsetSeconds) {
  if (balanceCache.at !== 0 && Date.now() - balanceCache.at < BALANCE_TTL_MS) return balanceCache;
  if (balancePending === undefined) {
    const account = ctx.get('deepseekAccount');
    if (!account || typeof account.getBalance !== 'function') {
      balanceCache = { at: Date.now(), value: null, error: 'unavailable' };
      return balanceCache;
    }
    balancePending = account.getBalance({ version: '0.0.0', locale, timezoneOffsetSeconds })
      .then((value) => {
        balanceCache = { at: Date.now(), value, error: undefined };
      })
      .catch((error) => {
        balanceCache = { at: Date.now(), value: null, error: String((error && error.message) || error) };
      })
      .finally(() => {
        balancePending = undefined;
      });
  }
  await balancePending;
  return balanceCache;
}

function allowedOrigin(origin) {
  if (typeof origin !== 'string' || origin === '') return undefined;
  // Desktop renderer pages run on the app scheme.
  if (origin.startsWith('dsh-app://')) return origin;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '::1' || url.hostname === '[::1]') {
      return origin;
    }
  } catch (error) {
    return undefined;
  }
  return undefined;
}

function setCors(res, origin) {
  if (origin !== undefined) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'Origin');
    res.setHeader('access-control-allow-methods', 'GET, OPTIONS');
    res.setHeader('access-control-allow-headers', 'x-dsh-balance-usage');
    res.setHeader('access-control-max-age', '600');
  }
  res.setHeader('cache-control', 'no-store');
}

function send(res, status, body, origin) {
  setCors(res, origin);
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

function isLoopback(request) {
  const address = request.socket && request.socket.remoteAddress;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

export function apply(ctx) {
  const server = ctx.get('webServer');
  if (!server) return;
  const handler = async (req, res) => {
    try {
      if (!isLoopback(req)) {
        send(res, 403, { ok: false, error: 'loopback only' });
        return;
      }
      const requestOrigin = req.headers.origin;
      const origin = allowedOrigin(requestOrigin);
      // A browser page from another origin must never read the account balance.
      if (requestOrigin !== undefined && origin === undefined) {
        send(res, 403, { ok: false, error: 'origin not allowed' });
        return;
      }
      if (req.method === 'OPTIONS') {
        setCors(res, origin);
        res.statusCode = 204;
        res.end();
        return;
      }
      if (req.method !== 'GET') {
        send(res, 405, { ok: false, error: 'method not allowed' }, origin);
        return;
      }
      const url = new URL(req.url || '/', 'http://localhost');
      if (url.pathname !== ROUTE + '/state') {
        send(res, 404, { ok: false, error: 'not found' }, origin);
        return;
      }
      const locale = url.searchParams.get('locale') || 'zh-CN';
      const tz = Number(url.searchParams.get('tz'));
      const timezoneOffsetSeconds = Number.isFinite(tz) ? tz : 28800;
      let prices;
      let priceError;
      try {
        prices = await readPrices();
      } catch (error) {
        priceError = String((error && error.message) || error);
        // Keep serving the last successfully parsed table while the retry waits.
        if (priceCache.models !== undefined) prices = { at: priceCache.at, models: priceCache.models };
      }
      const balance = await readBalance(ctx, locale, timezoneOffsetSeconds);
      send(res, 200, {
        ok: true,
        at: Date.now(),
        balance: balance.value,
        balanceError: balance.error || null,
        prices: prices && prices.models ? { models: prices.models, updatedAt: new Date(prices.at).toISOString() } : null,
        priceError: priceError || (prices && prices.error) || null,
      }, origin);
    } catch (error) {
      try {
        send(res, 500, { ok: false, error: String((error && error.message) || error) });
      } catch (_ignored) {
        // Response already closed.
      }
    }
  };
  ctx.effect(() => server.register({ kind: 'prefix', path: ROUTE, handler }), 'balance-usage: state route');
}
