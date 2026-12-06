# Balance and usage

Repository: <https://github.com/baixue-tc/dsh-balance-usage>

A DeepSeek Harness bundle that puts one compact row at the bottom-left of the
sidebar, directly above the account/avatar row. The row shows today's estimated
spend and the remaining balance; clicking it opens a popover with the token
detail, the recharge and bonus wallets, and the token prices of the current
model in this hour's peak or off-peak window.

## What it shows

| Line | Meaning |
|---|---|
| Today | Estimated spend of today's sessions, priced at the current window's rates |
| Balance | Remaining amount across the signed-in account's recharge and bonus wallets |
| Model rates | The current model's cache-hit / cache-miss / output prices per 1M tokens in this hour's window |
| Peak / off-peak | Beijing-time peak hours (Mon-Fri 09:00-12:00, 14:00-18:00, excluding Chinese public holidays); every other hour is off-peak and costs half |

The popover adds the input/output/cache-hit token counts, the per-model price
table (input cache hit, input cache miss, output, CNY per 1M tokens), and the
next window change.

## Data sources

- **Token usage**: the `tokenUsage` projection summary of each session updated
  today, read from the existing client session list. No session history is
  opened and no model request is made.
- **Balance**: the `account.getBalance` Remote method, the same read Settings →
  Account uses. It requires a signed-in DeepSeek account; otherwise the balance
  stays blank. The widget re-reads it once a minute while the page is open, and
  immediately when the page becomes visible again. When the Account settings
  surface has already loaded a balance, that shared value is shown instead and
  no extra request is needed.

### Balance read recovery

A read that has not settled within 8 seconds shows a timeout with a Refresh
action instead of leaving the row loading; the automatic poll then pauses for
10 minutes so a stuck call cannot pile up. Balance reads also wait for a
connected Host generation, so a call issued while the page is still connecting
is retried after `connection/reset`. If the balance stays blank, check
Settings → Account: the DeepSeek account remote is the only balance source.
- **Prices**: the official DeepSeek API price table (CNY per 1M tokens) in
  `client.js`, verified 2026-12-06 against
  <https://api-docs.deepseek.com/quick_start/pricing>.

## Limits

- Spend is an estimate: token usage is cumulative per session, so a session
  that spans several days contributes its whole total to today. Usage is priced
  at the current window's rates rather than at each request's own hour. A
  forked session carries the source prefix's usage, so that earlier part is
  counted once for the fork as well.
- Cache-write tokens are priced at the cache-miss rate (DeepSeek bills cache
  hits and misses, so this is normally zero).
- The holiday table covers 2026 with provisional 2027 dates. Extend or correct
  `HOLIDAY_RANGES` in `client.js` when the State Council publishes or revises
  the schedule, and update `MODELS` when DeepSeek changes prices.
- A closed page loses the last shown values; the widget reads again on the next
  load. Disabling the bundle removes the row immediately.

## Disable or remove

Turn the bundle off in **Plugins**, or remove the `@local/dsh-balance-usage`
bundle in the plugin inventory.

## Install on another machine

The bundle is one self-contained folder: no dependencies, no build step, no
network calls of its own. The fastest path is the repository itself:

**From GitHub**: open **Plugins → Add plugin** in DSH and paste the repository
URL (`https://github.com/baixue-tc/dsh-balance-usage`). The plugin manager
fetches the package and enables the bundle.

**From a folder or zip**:

1. Copy the `dsh-balance-usage` folder there (or copy the release zip and
   extract it; the zip keeps the same folder name).
2. Open DSH → **Plugins** → **Add plugin**, and give the **absolute path** to
   that folder. The plugin manager links the folder into the profile and
   enables the bundle; the row appears at the bottom-left above the account
   row after a page refresh.
3. If you only see `—` for the balance, sign in under **Settings → Account**:
   the balance comes from the DeepSeek account remote and needs that login.
4. To update the plugin later, replace the folder's files (a linked install
   reads them directly), reinstall from the new folder/zip, or update from the
   repository.

Requirements: a DSH build that provides the `sidebar.footer.action` seat and
the account Remote namespace — the shipped Web and Desktop profiles do. The
prices and holiday table are embedded in `client.js`; edit `MODELS` and
`HOLIDAY_RANGES` there if DeepSeek changes them, then refresh the page.
