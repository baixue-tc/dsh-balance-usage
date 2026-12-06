/**
 * Balance & usage widget for the DeepSeek Harness sidebar footer.
 *
 * Sits in `sidebar.footer.action`, directly above the account row: today's
 * estimated spend, the remaining DeepSeek balance, and the token prices that
 * apply in the current peak/off-peak window.
 *
 * Data sources:
 * - Today's spend: the Host session list's `tokenUsage` projection summaries,
 *   priced with the DeepSeek price table below at the current window's rates.
 * - Balance: the account Remote namespace (`account.getBalance`), the same
 *   read Settings > Account uses. Requires a signed-in DeepSeek account.
 * - Window: Beijing-time peak hours, Monday-Friday 09:00-12:00 and
 *   14:00-18:00, excluding Chinese public holidays; every other hour is
 *   off-peak and costs half.
 *
 * Official prices (CNY per 1M tokens, peak rates; checked 2026-12-06):
 * https://api-docs.deepseek.com/quick_start/pricing
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-balance-usage',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'balanceUsage';
    const VERSION = '1.3.1';
    const MINUTE_MS = 60 * 1000;
    const BEIJING_OFFSET_MS = 8 * 60 * MINUTE_MS;
    const PRICE_UNIT = 1_000_000;
    const CURRENCY_SYMBOL = { CNY: '¥', USD: '$' };

    // Official DeepSeek API prices in CNY per 1M tokens. These embedded values
    // are the fallback; the repository's prices.json (synced from the official
    // page by a GitHub Action) replaces them at runtime when reachable.
    const DEFAULT_MODELS = {
      'deepseek-flash': {
        name: 'DeepSeek-V4.1-Flash',
        short: 'Flash',
        peak: { hit: 0.04, miss: 2, output: 8 },
        offPeak: { hit: 0.02, miss: 1, output: 4 },
      },
      'deepseek-v4-pro': {
        name: 'DeepSeek-V4-Pro',
        short: 'Pro',
        peak: { hit: 0.3, miss: 9, output: 27 },
        offPeak: { hit: 0.15, miss: 4.5, output: 13.5 },
      },
    };
    let MODELS = DEFAULT_MODELS;
    const PRICE_SOURCES = [
      'https://cdn.jsdelivr.net/gh/baixue-tc/dsh-balance-usage@main/prices.json',
      'https://raw.githubusercontent.com/baixue-tc/dsh-balance-usage/main/prices.json',
    ];
    const PRICE_FETCH_TIMEOUT_MS = 5000;
    const PRICE_REFRESH_MS = 24 * 60 * MINUTE_MS;
    // Retired model names are still billed at Flash rates.
    const MODEL_ALIASES = {
      'deepseek-v4-flash': 'deepseek-flash',
      'deepseek-v4-flash-vision-exp': 'deepseek-flash',
    };
    const FALLBACK_MODEL = 'deepseek-flash';

    // Chinese public holidays: the whole day is off-peak on these dates.
    // Extend the table when the State Council publishes the next year.
    const HOLIDAY_RANGES = [
      '2026-01-01..2026-01-03',
      '2026-02-15..2026-02-23',
      '2026-04-04..2026-04-06',
      '2026-05-01..2026-05-05',
      '2026-06-19..2026-06-21',
      '2026-09-25..2026-09-27',
      '2026-10-01..2026-10-07',
      '2027-01-01..2027-01-03',
      '2027-02-05..2027-02-13',
      '2027-04-03..2027-04-05',
      '2027-05-01..2027-05-05',
      '2027-06-09..2027-06-09',
      '2027-09-15..2027-09-15',
      '2027-10-01..2027-10-07',
    ];
    const HOLIDAYS = new Set();
    for (const range of HOLIDAY_RANGES) {
      const [from, to] = range.split('..');
      const end = Date.parse(to + 'T00:00:00Z');
      for (let time = Date.parse(from + 'T00:00:00Z'); time <= end; time += 24 * 60 * MINUTE_MS) {
        HOLIDAYS.add(new Date(time).toISOString().slice(0, 10));
      }
    }

    /** Beijing calendar facts for one instant. */
    function beijing(date) {
      const shifted = new Date(date.getTime() + BEIJING_OFFSET_MS);
      return {
        key: shifted.toISOString().slice(0, 10),
        hour: shifted.getUTCHours(),
        weekday: shifted.getUTCDay(),
      };
    }

    function isPeak(date) {
      const local = beijing(date);
      if (local.weekday === 0 || local.weekday === 6) return false;
      if (HOLIDAYS.has(local.key)) return false;
      return (local.hour >= 9 && local.hour < 12) || (local.hour >= 14 && local.hour < 18);
    }

    /** The next instant the price window flips, up to 14 days ahead. */
    function nextWindowEdge(date) {
      const current = isPeak(date);
      let time = Math.ceil(date.getTime() / MINUTE_MS) * MINUTE_MS;
      for (let i = 0; i < 14 * 24 * 60; i += 1) {
        time += MINUTE_MS;
        if (isPeak(new Date(time)) !== current) return new Date(time);
      }
      return undefined;
    }

    function priceFor(modelId, peak) {
      const direct = typeof modelId === 'string' ? modelId : '';
      const canonical = MODEL_ALIASES[direct] || direct;
      const id = MODELS[canonical] === undefined ? FALLBACK_MODEL : canonical;
      const entry = MODELS[id];
      const rates = peak
        ? entry.peak
        : entry.offPeak || { hit: entry.peak.hit / 2, miss: entry.peak.miss / 2, output: entry.peak.output / 2 };
      return {
        id,
        name: entry.name,
        short: entry.short,
        hit: rates.hit,
        miss: rates.miss,
        output: rates.output,
      };
    }

    /** Parse one price object; every rate must be a finite non-negative number. */
    function ratesOf(value) {
      if (value === null || typeof value !== 'object') return undefined;
      const hit = Number(value.hit);
      const miss = Number(value.miss);
      const output = Number(value.output);
      if (![hit, miss, output].every(rate => Number.isFinite(rate) && rate >= 0)) return undefined;
      return { hit, miss, output };
    }

    /** Replace the embedded table with the repository's synced official table. */
    function applyRemotePrices(data) {
      if (data === null || typeof data !== 'object' || data.models === null || typeof data.models !== 'object') return false;
      let applied = 0;
      const next = { ...DEFAULT_MODELS };
      for (const id of Object.keys(DEFAULT_MODELS)) {
        const entry = data.models[id];
        if (entry === null || typeof entry !== 'object') continue;
        const peak = ratesOf(entry.peak);
        if (peak === undefined) continue;
        const offPeak = ratesOf(entry.offPeak) || {
          hit: peak.hit / 2,
          miss: peak.miss / 2,
          output: peak.output / 2,
        };
        next[id] = { ...DEFAULT_MODELS[id], peak, offPeak };
        applied += 1;
      }
      if (applied === 0) return false;
      MODELS = next;
      return true;
    }

    async function fetchPrices(url) {
      if (typeof fetch !== 'function') throw new Error('fetch unavailable');
      const controller = new AbortController();
      const timer = setTimeout(() => { controller.abort(); }, PRICE_FETCH_TIMEOUT_MS);
      try {
        const response = await fetch(url, {
          cache: 'no-store',
          signal: controller.signal,
          headers: { accept: 'application/json' },
        });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return await response.json();
      } finally {
        clearTimeout(timer);
      }
    }

    function formatMoney(value, currency) {
      const symbol = CURRENCY_SYMBOL[currency] || CURRENCY_SYMBOL.CNY;
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
      if (value > 0 && value < 0.005) return symbol + '<0.01';
      const amount = Math.abs(value) < 0.005 ? 0 : value;
      return symbol + amount.toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
    }

    function formatTokenCount(value) {
      return typeof value === 'number' && Number.isFinite(value)
        ? Math.round(value).toLocaleString()
        : '—';
    }

    function formatUnitPrice(value) {
      return String(Math.round(value * 100) / 100);
    }

    function formatClock(date) {
      return String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0');
    }

    function tokensOf(usage) {
      return {
        input: Math.max(0, Number(usage.uncachedInputTokens) || 0),
        output: Math.max(0, Number(usage.outputTokens) || 0),
        hit: Math.max(0, Number(usage.cacheReadTokens) || 0),
        write: Math.max(0, Number(usage.cacheWriteTokens) || 0),
      };
    }

    /**
     * Projection values of a session-list row. The client row exposes them as
     * `projectionValues`; the raw Host summary carries `projections.values`.
     */
    function rowValues(row) {
      if (!row) return undefined;
      if (row.projectionValues !== undefined) return row.projectionValues;
      if (row.projections && row.projections.values !== undefined) return row.projections.values;
      return undefined;
    }

    function selectedModel(values) {
      const selection = values && values.modelSelection;
      const chosen = selection ? (selection.next || selection.lastUsed) : null;
      return chosen && typeof chosen.model === 'string' ? chosen.model : null;
    }

    /**
     * Sum today's session token usage and price it at the current window.
     * Session summaries carry the `tokenUsage` and `modelSelection`
     * projections, so no per-session history is opened.
     */
    function aggregateToday(list, peak) {
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      const startMs = start.getTime();
      const rows = list && list.byId ? list.byId : {};
      const totals = { cost: 0, input: 0, output: 0, hit: 0, sessions: 0, counted: 0, priced: 0 };
      for (const id of Object.keys(rows)) {
        const row = rows[id];
        if (!row || typeof row.updatedAt !== 'number' || row.updatedAt < startMs) continue;
        totals.sessions += 1;
        const values = rowValues(row);
        const usage = values && values.tokenUsage;
        if (!usage) continue;
        const tokens = tokensOf(usage);
        if (tokens.input + tokens.output + tokens.hit + tokens.write === 0) continue;
        const price = priceFor(selectedModel(values), peak);
        const cost = (tokens.hit / PRICE_UNIT) * price.hit
          + ((tokens.input + tokens.write) / PRICE_UNIT) * price.miss
          + (tokens.output / PRICE_UNIT) * price.output;
        totals.cost += cost;
        totals.input += tokens.input;
        totals.output += tokens.output;
        totals.hit += tokens.hit;
        totals.counted += 1;
        totals.priced += 1;
      }
      return totals;
    }

    /** The Session in view (else the most recently active one) and its model. */
    function currentModel(list) {
      const rows = list && list.byId ? list.byId : {};
      let fallback = null;
      let main = null;
      for (const id of Object.keys(rows)) {
        const row = rows[id];
        if (!row || row.origin === 'subagent') continue;
        const model = selectedModel(rowValues(row));
        if (model === null) continue;
        if (fallback === null || row.updatedAt > fallback.updatedAt) fallback = { model, updatedAt: row.updatedAt };
        const mainView = row.retainedBy && row.retainedBy.mainView ? row.retainedBy.mainView : 0;
        if (mainView > 0 && (main === null || row.updatedAt > main.updatedAt)) {
          main = { model, updatedAt: row.updatedAt };
        }
      }
      return main ? main.model : fallback ? fallback.model : null;
    }

    function sumWallets(wallets, currency) {
      if (!Array.isArray(wallets)) return 0;
      let sum = 0;
      for (const wallet of wallets) {
        if (!wallet || wallet.currency !== currency) continue;
        const amount = Number(wallet.balance);
        if (Number.isFinite(amount)) sum += amount;
      }
      return sum;
    }

    /** The wallet currency to display: CNY when the account holds one, else USD. */
    function balanceCurrency(normal, bonus) {
      const has = (wallets, currency) => Array.isArray(wallets)
        && wallets.some(wallet => wallet && wallet.currency === currency);
      if (has(normal, 'CNY') || has(bonus, 'CNY')) return 'CNY';
      if (has(normal, 'USD') || has(bonus, 'USD')) return 'USD';
      return 'CNY';
    }

    /** One normalized balance value for a wallet pair. */
    function readyBalance(normal, bonuses, source) {
      const currency = balanceCurrency(normal, bonuses);
      const recharge = sumWallets(normal, currency);
      const bonus = sumWallets(bonuses, currency);
      return { status: 'ready', currency, recharge, bonus, total: recharge + bonus, source };
    }

    /**
     * Read the balance another account surface already loaded. The Account
     * settings plugin keeps one shared snapshot and refreshes it on boot and on
     * every account frame, so this needs no request of its own.
     */
    function accountUiBalance(ctx) {
      try {
        const ui = ctx.get('accountUi');
        if (!ui || typeof ui.getSnapshot !== 'function') return undefined;
        const snapshot = ui.getSnapshot();
        const details = snapshot && snapshot.details;
        const balance = details && details.balance;
        if (!balance || balance.status !== 'ready') return undefined;
        return readyBalance(balance.value, balance.bonusWallets, 'accountUi');
      } catch (error) {
        return undefined;
      }
    }

    /**
     * The Host origin reachable over HTTP. Web pages use their own origin; the
     * Desktop renderer uses the transport URL the Host advertises.
     */
    function hostOrigin() {
      try {
        const transport = globalThis.__DSH_TRANSPORT__;
        if (transport && typeof transport.streamBaseUrl === 'string' && transport.streamBaseUrl !== '') {
          return new URL(transport.streamBaseUrl).origin;
        }
      } catch (error) {
        // Fall through to the document origin.
      }
      try {
        if (typeof location !== 'undefined' && /^https?:$/.test(location.protocol)) return location.origin;
      } catch (error) {
        // No document origin.
      }
      return undefined;
    }

    function hostMetadata(ctx) {
      let locale = 'zh-CN';
      try {
        const active = ctx.locale.getSnapshot().active;
        if (typeof active === 'string' && active !== '') locale = active;
      } catch (error) {
        // The Host route tolerates the default locale.
      }
      return { locale, tz: -new Date().getTimezoneOffset() * 60 };
    }

    /** Read balance and prices from the Host route owned by this bundle's Host half. */
    async function fetchHostState(ctx) {
      const origin = hostOrigin();
      if (origin === undefined || typeof fetch !== 'function') throw new Error('host route unavailable');
      const { locale, tz } = hostMetadata(ctx);
      const url = origin + '/dsh-balance-usage/state?locale=' + encodeURIComponent(locale) + '&tz=' + String(tz);
      const controller = new AbortController();
      const timer = setTimeout(() => { controller.abort(); }, BALANCE_TIMEOUT_MS);
      try {
        const response = await fetch(url, {
          cache: 'no-store',
          signal: controller.signal,
          headers: { 'x-dsh-balance-usage': '1' },
        });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return await response.json();
      } finally {
        clearTimeout(timer);
      }
    }

    const BALANCE_TIMEOUT_MS = 6000;
    const BALANCE_IDLE_MS = 9000;

    function createController(ctx) {
      let windowState = { peak: isPeak(new Date()), next: nextWindowEdge(new Date()) };
      let usageState = { status: 'loading', cost: 0, input: 0, output: 0, hit: 0, sessions: 0, counted: 0 };
      let modelState = priceFor(FALLBACK_MODEL, windowState.peak);
      let balanceState = { status: 'loading' };
      let balanceError = null;
      let priceState = { status: 'embedded', updatedAt: null };
      let refreshing = false;
      let busy = false;
      let callSerial = 0;

      const listeners = new Set();
      let snapshot = { window: windowState, usage: usageState, model: modelState, balance: balanceState, busy, balanceError, price: priceState };
      let fingerprint = JSON.stringify(snapshot);
      const emit = () => {
        try {
          const next = { window: windowState, usage: usageState, model: modelState, balance: balanceState, busy, balanceError, price: priceState };
          const nextFingerprint = JSON.stringify(next);
          if (nextFingerprint === fingerprint) return;
          fingerprint = nextFingerprint;
          snapshot = next;
        } catch (error) {
          return;
        }
        for (const listener of Array.from(listeners)) {
          // A subscriber failure must never leave this controller's state stuck.
          try { listener(); } catch (error) { /* ignored */ }
        }
      };

      const derive = () => {
        const now = new Date();
        const peak = isPeak(now);
        if (windowState.next === undefined || now.getTime() >= windowState.next.getTime()) {
          windowState = { peak, next: nextWindowEdge(now) };
        } else {
          windowState = { peak, next: windowState.next };
        }
        let list;
        try {
          const sessions = ctx.get('sessions');
          list = sessions ? sessions.list.getSnapshot() : undefined;
        } catch (error) {
          list = undefined;
        }
        const usage = aggregateToday(list, peak);
        usageState = list
          ? { status: 'ready', ...usage }
          : { status: 'loading', cost: 0, input: 0, output: 0, hit: 0, sessions: 0, counted: 0 };
        modelState = priceFor(currentModel(list), peak);
        if (balanceState.status !== 'ready' || balanceState.source === 'accountUi') {
          const shared = accountUiBalance(ctx);
          if (shared !== undefined) balanceState = shared;
        }
        emit();
      };

      /**
       * Record a failed read without discarding a value already on screen; the
       * old amount stays visible and the popover shows the failure beside it.
       */
      const failBalance = (status, error) => {
        balanceError = error;
        if (balanceState.status === 'ready') {
          balanceState = { ...balanceState, stale: true };
          return;
        }
        const shared = accountUiBalance(ctx);
        balanceState = shared === undefined ? { status } : { ...shared, stale: true };
      };

      const clearBusy = (call) => {
        if (call !== callSerial) return;
        refreshing = false;
        busy = false;
        emit();
      };

      const readBalance = async (manual) => {
        // A manual click may supersede an in-flight read; polling waits.
        if (refreshing && manual !== true) return;
        const call = ++callSerial;
        refreshing = true;
        busy = true;
        emit();
        // Independent watchdog: whatever happens to the request, the button
        // returns to its normal state within BALANCE_IDLE_MS.
        const idleTimer = window.setTimeout(() => {
          if (call !== callSerial) return;
          if (busy || refreshing) {
            failBalance('timeout', 'timeout');
            clearBusy(call);
          }
        }, BALANCE_IDLE_MS);
        let data;
        try {
          data = await fetchHostState(ctx);
        } catch (error) {
          data = undefined;
        }
        if (call !== callSerial) {
          window.clearTimeout(idleTimer);
          return;
        }
        try {
          if (data && data.ok === true) {
            if (data.prices && data.prices.models && applyRemotePrices({ models: data.prices.models })) {
              priceState = {
                status: 'remote',
                updatedAt: typeof data.prices.updatedAt === 'string' ? data.prices.updatedAt : null,
              };
            }
            if (data.balanceError) {
              failBalance('failed', data.balanceError);
            } else if (data.balance === null || data.balance === undefined) {
              balanceState = { status: 'signedOut' };
              balanceError = null;
            } else if (data.balance.status === 'ready') {
              balanceState = {
                ...readyBalance(data.balance.value, data.balance.bonusWallets, 'host'),
                updatedAt: typeof data.at === 'number' ? data.at : Date.now(),
              };
              balanceError = null;
            } else {
              failBalance('failed', 'unready');
            }
          } else {
            // Host route unreachable: keep the Account settings snapshot.
            const shared = accountUiBalance(ctx);
            if (shared !== undefined) balanceState = shared;
          }
        } finally {
          window.clearTimeout(idleTimer);
          derive();
          clearBusy(call);
        }
      };

      const loadPrices = async () => {
        priceState = { status: priceState.status === 'remote' ? 'remote' : 'loading', updatedAt: priceState.updatedAt };
        emit();
        for (const url of PRICE_SOURCES) {
          try {
            const data = await fetchPrices(url);
            if (applyRemotePrices(data)) {
              priceState = { status: 'remote', updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : null };
              derive();
              return;
            }
          } catch (error) {
            // Try the next mirror, then keep the embedded table.
          }
        }
        priceState = { status: priceState.status === 'remote' ? 'remote' : 'failed', updatedAt: priceState.updatedAt };
        emit();
      };

      return {
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        },
        derive,
        loadPrices,
        poll: () => {
          derive();
          void readBalance(false);
        },
        refresh: () => {
          derive();
          void readBalance(true);
        },
      };
    }

    /** Small coin mark with a ¥ glyph, drawn as paths so it survives at row size. */
    function CoinMark(props) {
      const size = props.size || 18;
      return h('svg', {
        viewBox: '0 0 36 36', width: size, height: size, 'aria-hidden': 'true', focusable: 'false',
      },
      h('circle', { cx: 18, cy: 18, r: 10, fill: 'none', stroke: 'currentColor', strokeWidth: 2.4 }),
      h('path', {
        d: 'M13.4 12.4 L18 17.8 L22.6 12.4', fill: 'none', stroke: 'currentColor',
        strokeWidth: 2.3, strokeLinecap: 'round', strokeLinejoin: 'round',
      }),
      h('path', { d: 'M18 17.8 V24.6', fill: 'none', stroke: 'currentColor', strokeWidth: 2.3, strokeLinecap: 'round' }),
      h('path', { d: 'M14.2 19.9 H21.8', fill: 'none', stroke: 'currentColor', strokeWidth: 2.3, strokeLinecap: 'round' }),
      h('path', { d: 'M14.2 22.6 H21.8', fill: 'none', stroke: 'currentColor', strokeWidth: 2.3, strokeLinecap: 'round' }));
    }

    const STYLES = `
      .dbu-root { display: flex; width: 100%; min-width: 0; }
      .dbu-root-rail { width: 36px; }
      .dbu-trigger { -webkit-appearance: none; appearance: none; display: flex; align-items: center; gap: 8px; width: 100%; min-width: 0; margin: 0; padding: 5px 9px; border: 0; border-radius: var(--dsw-radius-md, 8px); background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; line-height: 16px; text-align: left; cursor: pointer; box-sizing: border-box; }
      .dbu-trigger:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: -2px; }
      @media (hover: hover) { .dbu-trigger:hover { background: var(--dsw-alias-interactive-bg-hover); } }
      .dbu-rail { width: 36px; height: 36px; padding: 0; justify-content: center; border-radius: 12px; }
      .dbu-icon { position: relative; flex: none; display: inline-flex; align-items: center; justify-content: center; color: var(--dsw-alias-label-secondary); }
      .dbu-dot { position: absolute; right: -2px; bottom: -1px; width: 6px; height: 6px; border-radius: 50%; box-shadow: 0 0 0 1.5px var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-base)); }
      .dbu-dot-off { background: var(--dsw-alias-state-success-primary); }
      .dbu-dot-peak { background: var(--dsw-alias-state-warn-primary); }
      .dbu-lines { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1 1 auto; }
      .dbu-line { display: flex; align-items: center; gap: 4px; min-width: 0; white-space: nowrap; overflow: hidden; }
      .dbu-key { flex: none; color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .dbu-value { min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--dsw-alias-label-primary); font-weight: 500; font-variant-numeric: tabular-nums; }
      .dbu-line-secondary .dbu-key, .dbu-window { flex: none; color: var(--dsw-alias-label-caption); font-size: 11px; font-weight: 400; }
      .dbu-line-price { font-size: 10px; line-height: 13px; }
      .dbu-line-price .dbu-key { font-size: 10px; color: var(--dsw-alias-label-caption); }
      .dbu-line-price .dbu-value { font-size: 10px; font-weight: 400; color: var(--dsw-alias-label-caption); }
      .dbu-popover { position: fixed; z-index: 1200; display: flex; flex-direction: column; gap: 8px; max-height: calc(100vh - 24px); overflow: auto; padding: 12px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; background: var(--dsw-alias-bg-layer-2); box-shadow: 0 8px 24px rgba(0, 0, 0, 0.16); color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 17px; box-sizing: border-box; }
      .dbu-popover:focus { outline: none; }
      .dbu-pop-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .dbu-pop-title { font-size: 13px; font-weight: 600; }
      .dbu-refresh { -webkit-appearance: none; appearance: none; border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 11px; line-height: 16px; padding: 1px 8px; border-radius: 999px; cursor: pointer; }
      .dbu-refresh:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
      .dbu-refresh:disabled { opacity: 0.6; cursor: default; }
      .dbu-refresh:disabled:hover { background: transparent; color: var(--dsw-alias-label-secondary); }
      .dbu-refresh:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 1px; }
      .dbu-spinner { display: inline-block; width: 8px; height: 8px; margin-left: 5px; border: 1.5px solid var(--dsw-alias-border-l3); border-top-color: var(--dsw-alias-state-business-primary); border-radius: 50%; vertical-align: -1px; animation: dbu-spin 0.8s linear infinite; }
      @keyframes dbu-spin { to { transform: rotate(360deg); } }
      .dbu-status { padding-top: 6px; border-top: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-caption); font-size: 10px; line-height: 14px; }
      .dbu-window-row { display: flex; align-items: center; gap: 6px; color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .dbu-window-dot { flex: none; width: 7px; height: 7px; border-radius: 50%; }
      .dbu-section { display: flex; flex-direction: column; gap: 2px; padding-top: 8px; border-top: 1px solid var(--dsw-alias-border-l2); }
      .dbu-section-label { color: var(--dsw-alias-label-secondary); font-size: 11px; }
      .dbu-amount { font-size: 18px; font-weight: 600; font-variant-numeric: tabular-nums; }
      .dbu-caption { color: var(--dsw-alias-label-tertiary); font-size: 11px; }
      .dbu-muted { color: var(--dsw-alias-label-caption); }
      .dbu-warn { color: var(--dsw-alias-state-warn-label); }
      .dbu-price-row { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
      .dbu-price { color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; }
      .dbu-note { padding-top: 6px; border-top: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-caption); font-size: 10px; line-height: 14px; }
    `;

    function BalanceUsage(props) {
      const wide = props.wide !== false;
      const controller = props.controller;
      const t = typeof props.t === 'function' ? props.t : key => key;
      const state = React.useSyncExternalStore(controller.subscribe, controller.getSnapshot);
      const [open, setOpen] = React.useState(false);
      const [anchor, setAnchor] = React.useState(null);
      const triggerRef = React.useRef(null);
      const popoverRef = React.useRef(null);

      React.useEffect(() => {
        if (!open) return undefined;
        const onPointerDown = (event) => {
          const popover = popoverRef.current;
          const trigger = triggerRef.current;
          if (popover && popover.contains(event.target)) return;
          if (trigger && trigger.contains(event.target)) return;
          setOpen(false);
        };
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return;
          setOpen(false);
          if (triggerRef.current) triggerRef.current.focus();
        };
        document.addEventListener('pointerdown', onPointerDown, true);
        document.addEventListener('keydown', onKeyDown, true);
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true);
          document.removeEventListener('keydown', onKeyDown, true);
        };
      }, [open]);

      React.useEffect(() => {
        if (open && popoverRef.current) popoverRef.current.focus();
      }, [open]);

      // The anchor is sampled once; a resize or a rail/wide switch would leave
      // the popover detached, so close instead of showing it at a stale place.
      React.useEffect(() => {
        if (!open) return undefined;
        const close = () => { setOpen(false); };
        window.addEventListener('resize', close);
        return () => { window.removeEventListener('resize', close); };
      }, [open]);

      React.useEffect(() => {
        setOpen(false);
      }, [wide]);

      const toggle = () => {
        if (open) {
          setOpen(false);
          return;
        }
        const rect = triggerRef.current ? triggerRef.current.getBoundingClientRect() : null;
        if (rect) {
          const width = Math.min(300, Math.max(220, window.innerWidth - 16));
          const maxLeft = Math.max(8, window.innerWidth - width - 8);
          const left = wide
            ? Math.min(Math.max(8, rect.left), maxLeft)
            : Math.min(Math.max(8, rect.right + 8), maxLeft);
          setAnchor({ left, bottom: Math.max(8, window.innerHeight - rect.top + 8), width });
        }
        controller.refresh();
        setOpen(true);
      };

      const current = state.window || {};
      const usage = state.usage || { status: 'loading' };
      const balance = state.balance || { status: 'loading' };
      const model = state.model;
      const price = state.price || { status: 'embedded' };
      const peak = current.peak === true;
      const windowLabel = peak ? t('window.peak') : t('window.off');
      const todayText = usage.status === 'ready' ? formatMoney(usage.cost, 'CNY') : '…';
      const balanceText = balance.status === 'ready' ? formatMoney(balance.total, balance.currency)
        : balance.status === 'loading' ? '…' : '—';
      const triggerLabel = t('trigger.tooltip') + ' · ' + t('today.short') + ' ' + todayText
        + ' · ' + t('balance.short') + ' ' + balanceText;

      const trigger = h('button', {
        ref: triggerRef,
        type: 'button',
        className: 'dbu-trigger' + (wide ? '' : ' dbu-rail'),
        'aria-label': triggerLabel,
        'aria-haspopup': 'dialog',
        'aria-expanded': open ? 'true' : 'false',
        title: triggerLabel,
        onClick: toggle,
      },
      h('span', { className: 'dbu-icon' },
        h(CoinMark, { size: wide ? 18 : 20 }),
        h('span', { className: 'dbu-dot ' + (peak ? 'dbu-dot-peak' : 'dbu-dot-off') })),
      wide ? h('span', { className: 'dbu-lines' },
        h('span', { className: 'dbu-line' },
          h('span', { className: 'dbu-key' }, t('today.short')),
          h('span', { className: 'dbu-value' }, todayText)),
        h('span', { className: 'dbu-line dbu-line-secondary' },
          h('span', { className: 'dbu-key' }, t('balance.short')),
          h('span', { className: 'dbu-value' }, balanceText),
          h('span', { className: 'dbu-window' }, ' · ' + windowLabel)),
        h('span', { className: 'dbu-line dbu-line-price' },
          h('span', { className: 'dbu-key' }, model.short),
          h('span', { className: 'dbu-value' }, t('price.compact', {
            hit: formatUnitPrice(model.hit),
            miss: formatUnitPrice(model.miss),
            output: formatUnitPrice(model.output),
          }) + ' /M'))) : null);

      const popover = open && anchor ? h('div', {
        ref: popoverRef,
        role: 'dialog',
        'aria-label': t('title'),
        tabIndex: -1,
        className: 'dbu-popover',
        style: {
          left: anchor.left + 'px',
          bottom: anchor.bottom + 'px',
          width: anchor.width + 'px',
          maxHeight: Math.max(160, window.innerHeight - anchor.bottom - 12) + 'px',
        },
      },
      h('div', { className: 'dbu-pop-header' },
        h('span', { className: 'dbu-pop-title' }, t('title')),
        h('button', {
          type: 'button',
          className: 'dbu-refresh' + (state.busy === true ? ' dbu-refreshing' : ''),
          title: state.busy === true ? t('refresh.busy') : t('refresh'),
          onClick: () => controller.refresh(),
        }, t('refresh'), state.busy === true ? h('span', { className: 'dbu-spinner' }) : null)),
      h('div', { className: 'dbu-window-row' },
        h('span', { className: 'dbu-window-dot ' + (peak ? 'dbu-dot-peak' : 'dbu-dot-off') }),
        h('span', {}, peak ? t('window.label.peak') : t('window.label.off')),
        current.next ? h('span', { className: 'dbu-muted' }, ' · ' + t('window.next', { time: formatClock(current.next) })) : null),
      h('div', { className: 'dbu-section' },
        h('div', { className: 'dbu-section-label' }, t('usage.title')),
        h('div', { className: 'dbu-amount' }, todayText),
        usage.status === 'ready' && usage.counted > 0
          ? h('div', { className: 'dbu-caption' }, t('usage.tokens', {
            input: formatTokenCount(usage.input),
            output: formatTokenCount(usage.output),
            hit: formatTokenCount(usage.hit),
          }))
          : null,
        usage.status === 'ready' && usage.counted > 0
          ? h('div', { className: 'dbu-caption dbu-muted' }, t('usage.sessions', { count: String(usage.counted) }))
          : null,
        usage.status !== 'ready'
          ? h('div', { className: 'dbu-caption' }, t('loading'))
          : null),
      h('div', { className: 'dbu-section' },
        h('div', { className: 'dbu-section-label' }, t('cost.title')),
        h('div', { className: 'dbu-amount' }, balanceText),
        balance.status === 'ready'
          ? h('div', { className: 'dbu-caption' }, t('cost.wallets', {
            recharge: formatMoney(balance.recharge, balance.currency),
            bonus: formatMoney(balance.bonus, balance.currency),
          }))
          : null,
        balance.status === 'ready' && (balance.stale === true || state.balanceError)
          ? h('div', { className: 'dbu-caption dbu-warn' }, t('balance.stale', { code: String(state.balanceError || '') }))
          : null,
        balance.status === 'failed'
          ? h('div', { className: 'dbu-caption dbu-warn' }, t('balance.failed'))
          : null,
        balance.status === 'timeout'
          ? h('div', { className: 'dbu-caption dbu-warn' }, t('balance.timeout'))
          : null,
        balance.status === 'signedOut'
          ? h('div', { className: 'dbu-caption dbu-muted' }, t('balance.signedOut'))
          : null,
        balance.status === 'unavailable'
          ? h('div', { className: 'dbu-caption dbu-muted' }, t('balance.unavailable'))
          : null,
        balance.status === 'loading'
          ? h('div', { className: 'dbu-caption' }, t('loading'))
          : null),
      h('div', { className: 'dbu-section' },
        h('div', { className: 'dbu-section-label' }, t('price.title') + ' · ' + model.name),
        h('div', { className: 'dbu-price-row' },
          h('span', {}, t('price.hit')),
          h('span', { className: 'dbu-price' }, '¥' + formatUnitPrice(model.hit))),
        h('div', { className: 'dbu-price-row' },
          h('span', {}, t('price.miss')),
          h('span', { className: 'dbu-price' }, '¥' + formatUnitPrice(model.miss))),
        h('div', { className: 'dbu-price-row' },
          h('span', {}, t('price.output')),
          h('span', { className: 'dbu-price' }, '¥' + formatUnitPrice(model.output))),
        h('div', { className: 'dbu-caption dbu-muted' }, t('price.unit')),
        h('div', { className: 'dbu-caption dbu-muted' },
          price.status === 'remote'
            ? t('price.source.remote', { date: String(price.updatedAt || '').slice(0, 10) })
            : t('price.source.embedded'))),
      h('div', { className: 'dbu-note' }, t('estimate')),
      h('div', { className: 'dbu-status' },
        t('status.version', { version: VERSION }),
        ' · ',
        balance.status === 'ready' && balance.updatedAt
          ? t('status.updated', { time: formatClock(new Date(balance.updatedAt)) })
          : balance.source === 'accountUi' ? t('status.shared') : t('status.none'))) : null;

      return h(React.Fragment, null, h('style', null, STYLES),
        h('div', { className: 'dbu-root' + (wide ? '' : ' dbu-root-rail') }, trigger, popover));
    }

    const en = {
      'trigger.tooltip': 'View today\'s spend, balance, and model token prices',
      'today.short': 'Today',
      'balance.short': 'Balance',
      'window.peak': 'peak rates',
      'window.off': 'off-peak half price',
      'title': 'Balance & usage',
      'refresh': 'Refresh',
      'refresh.busy': 'Refreshing…',
      'window.label.peak': 'Peak hours · full price',
      'window.label.off': 'Off-peak · half price',
      'window.next': 'next change at {time}',
      'usage.title': 'Spent today',
      'usage.tokens': 'Input {input} · output {output} · cache hits {hit}',
      'usage.sessions': 'Across {count} session(s) with usage',
      'cost.title': 'Balance',
      'cost.wallets': 'Recharge {recharge} · bonus {bonus}',
      'price.title': 'Current model prices',
      'price.hit': 'Input · cache hit',
      'price.miss': 'Input · cache miss',
      'price.output': 'Output',
      'price.compact': 'hit ¥{hit} · miss ¥{miss} · out ¥{output}',
      'price.unit': 'CNY per 1M tokens; off-peak costs half',
      'estimate': 'Spent today is estimated from session token usage at the current window\'s rates.',
      'loading': 'Loading…',
      'balance.failed': 'Balance read failed; try Refresh.',
      'balance.timeout': 'Balance read timed out; try Refresh.',
      'balance.stale': 'Showing the last read; refresh failed ({code}).',
      'balance.signedOut': 'Sign in to a DeepSeek account to read the balance.',
      'balance.unavailable': 'Balance is unavailable in this build.',
      'price.source.remote': 'Prices synced from the official page ({date})',
      'price.source.embedded': 'Built-in official prices (sync unavailable)',
      'status.version': 'v{version}',
      'status.updated': 'balance updated {time}',
      'status.shared': 'balance from Account page',
      'status.none': 'balance not loaded yet',
    };

    const zh = {
      'trigger.tooltip': '查看今日消耗、余额与模型 token 价格',
      'today.short': '今日',
      'balance.short': '余额',
      'window.peak': '高峰全价',
      'window.off': '空闲半价',
      'title': '余额与用量',
      'refresh': '刷新',
      'refresh.busy': '刷新中…',
      'window.label.peak': '高峰时段 · 全价',
      'window.label.off': '空闲时段 · 半价',
      'window.next': '下次切换 {time}',
      'usage.title': '今日消耗',
      'usage.tokens': '输入 {input} · 输出 {output} · 缓存命中 {hit}',
      'usage.sessions': '共 {count} 个会话产生了用量',
      'cost.title': '余额',
      'cost.wallets': '充值 {recharge} · 赠送 {bonus}',
      'price.title': '当前模型价格',
      'price.hit': '输入 · 缓存命中',
      'price.miss': '输入 · 缓存未命中',
      'price.output': '输出',
      'price.compact': '命中¥{hit} · 未命中¥{miss} · 输出¥{output}',
      'price.unit': '元 / 百万 tokens，空闲时段为半价',
      'estimate': '今日消耗按当前时段单价估算，仅供参考。',
      'loading': '读取中…',
      'balance.failed': '余额读取失败，可点「刷新」重试。',
      'balance.timeout': '余额读取超时，可点「刷新」重试。',
      'balance.stale': '显示上次读取的余额（刷新失败：{code}）',
      'balance.signedOut': '登录 DeepSeek 账号后可读取余额。',
      'balance.unavailable': '当前版本无法读取余额。',
      'price.source.remote': '价格已从官方页面同步（{date}）',
      'price.source.embedded': '内置官方价格（未同步）',
      'status.version': 'v{version}',
      'status.updated': '余额更新于 {time}',
      'status.shared': '余额来自账号页',
      'status.none': '余额尚未读取',
    };

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'balance-usage: dictionaries');
        const controller = createController(ctx);
        ctx.effect(() => {
          let unsubscribe = () => {};
          let scheduled;
          try {
            const sessions = ctx.get('sessions');
            if (sessions && sessions.list && typeof sessions.list.subscribe === 'function') {
              // The list updates while a turn streams; coalesce those frames
              // instead of re-aggregating every session on each one.
              unsubscribe = sessions.list.subscribe(() => {
                if (scheduled !== undefined) return;
                scheduled = window.setTimeout(() => {
                  scheduled = undefined;
                  controller.derive();
                }, 400);
              });
            }
          } catch (error) {
            // Without the session list the widget still shows balance and prices.
          }
          const deriveTimer = window.setInterval(controller.derive, 30 * 1000);
          const balanceTimer = window.setInterval(controller.poll, 30 * 1000);
          const priceTimer = window.setInterval(() => { void controller.loadPrices(); }, PRICE_REFRESH_MS);
          const onVisible = () => {
            if (document.visibilityState === 'visible') controller.refresh();
          };
          document.addEventListener('visibilitychange', onVisible);
          let offAccountUi = () => {};
          try {
            if (typeof ctx.on === 'function') {
              offAccountUi = ctx.on('account-ui/change', () => { controller.derive(); });
            }
          } catch (error) {
            // Without the shared account events the periodic poll still runs.
          }
          // A generation started before this plugin mounted emits no reset;
          // read once when it is already connected, otherwise wait for it.
          let resetDisposer = () => {};
          try {
            if (typeof ctx.on === 'function') {
              resetDisposer = ctx.on('connection/reset', () => { controller.refresh(); });
            }
          } catch (error) {
            // Without the reset event the periodic poll still runs.
          }
          // Usage needs no Host generation; the balance reads the local Host route.
          controller.derive();
          void controller.loadPrices();
          controller.refresh();
          return () => {
            unsubscribe();
            if (scheduled !== undefined) window.clearTimeout(scheduled);
            window.clearInterval(deriveTimer);
            window.clearInterval(balanceTimer);
            window.clearInterval(priceTimer);
            document.removeEventListener('visibilitychange', onVisible);
            offAccountUi();
            resetDisposer();
          };
        }, 'balance-usage: refresh loop');
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action',
          id: 'balance-usage',
          order: 5,
          locale: NS,
          inject: () => ({ controller }),
        }, BalanceUsage));
      },
    };
  },
});
