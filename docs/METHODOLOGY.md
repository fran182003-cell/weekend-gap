# Methodology

How Weekend Gap measures a weekend, which weekends it leaves out and why, and how it builds its statistics. Each rule
points to the code that applies it.

This document describes the method only. The repository contains no market data, so there are no result tables here: after
`npm run snapshot` records the data with your own CoinGecko key, the page `/methodology` shows every count and figure this
document refers to, computed from your recording.

> Not financial advice. These are historical measurements of onchain prices, not forecasts. Tokenized stocks carry
> issuer, liquidity and pause risk.

## 1. Universe and data

- **Tokens**: seven xStocks tokens on Solana: TSLAx, SPYx, NVDAx, AAPLx, GOOGLx, MSTRx, CRCLx (`lib/data/universe.ts`).
  They are resolved through the CoinGecko API: `/rwas/list` → `/rwas/{id}?tokens=true` (Solana mint) →
  `/onchain/networks/solana/tokens/{mint}/pools`. They were chosen for coverage: tokens whose pools left many weekends
  without a recent trade at one of the three points were left out.
- **Candidate pools**: stablecoin quote (USDC or USDT), the stock token as base, reserve ≥ `MIN_RESERVE_USD` ($50,000 by
  default) on the recording date. A weekend is measured on one of them, so not every candidate is ever the measured pool.
- **Prices**: 5-minute candles in USD of each candidate pool
  ([`ohlcv/minute?aggregate=5`](https://docs.coingecko.com/reference/pool-ohlcv-contract-address), with
  `include_empty_intervals=true`), from 60 minutes before the Friday close to 65 minutes after the Monday open.
- **Recording**: `npm run snapshot` stores every response as received in `data/snapshot/<date>/` on your machine, with its
  sha256 in `manifest.json`. Git ignores that folder ([`data/README.md`](../data/README.md)). Completed weekends are always
  computed from the recording, in every data mode.
- **Coverage**: every weekend from 2025-06-28 to the last completed one. A ticker-weekend with no candidate pool in
  existence yet is not listed, because there is nothing to measure.

## 2. Calendar

`lib/gap/calendar.ts`. All market times are New York wall-clock times converted with real DST rules
(`@date-fns/tz`, zone `America/New_York`).

- `t_close`: last NYSE trading day before the weekend, 16:00 ET (13:00 ET on scheduled early closes, for example
  2026-11-27).
- `t_open`: next NYSE trading day after the weekend, 09:30 ET.
- A weekend is **long** when a holiday falls on the Friday before or the Monday after it (Good Friday, MLK, Presidents,
  Memorial, Labor Day…).
- Holidays and early closes are hard-coded for 2025–2027 from the
  [NYSE calendar](https://www.nyse.com/markets/hours-calendars) and the
  [ICE announcement of the 2025–2027 calendar](https://ir.theice.com/press/news-details/2024/NYSE-Group-Announces-2025-2026-and-2027-Holiday-and-Early-Closings-Calendar/default.aspx),
  plus the [closure of January 9, 2025](https://ir.theice.com/press/news-details/2024/The-New-York-Stock-Exchange-Will-Close-Markets-on-January-9-to-Honor-the-Passing-of-Former-President-Jimmy-Carter-on-National-Day-of-Mourning/default.aspx).
  A date outside that range raises an error instead of guessing. Unit tests cover both DST changes, Good Friday, MLK
  Day and the early close of 2026-11-27.

## 3. The three prices of a weekend

`lib/gap/points.ts`. Each price is the close of a 5-minute onchain candle of one pool. None of them is the official
price of the underlying stock.

| Point | Reference candle | Meaning |
|---|---|---|
| `C_fri` | the candle that starts at `t_close − 5 min` | Friday close (onchain): the token price when NYSE closes. |
| `P_obs` | the candle that contains the observation time | Weekend price. Observation time: Sunday 19:00 ET by default, or Sunday 12:00 ET, or Saturday 12:00 ET. |
| `O_mon` | the candle that starts at `t_open` | Monday open (onchain): the close of the 09:30–09:35 ET candle, after the first minutes of arbitrage. |

- Price of a point = close of the last candle with volume > 0 that starts at or before the reference candle. With
  `include_empty_intervals=true` this is the close of the reference candle itself. Nothing is interpolated.
- **Staleness**: age = minutes from the start of that last traded candle to the start of the reference candle. A
  point is `stale` when there is no traded candle or the age is above its limit: **10 min** for `C_fri` and `O_mon`,
  **60 min** for `P_obs` (`STALENESS_LIMITS_MIN`).
- **Coverage**: if the candles are known to end before the reference candle closes (a truncated download), the point
  is `no_coverage`, never `stale`. A truncated download therefore cannot be read as "no trades".

## 4. Metrics

`lib/gap/metrics.ts`, computed only when both points of each ratio are `ok`:

```
m = P_obs / C_fri − 1    weekend move
g = O_mon / C_fri − 1    Monday gap
r = O_mon / P_obs − 1    buy at the weekend price, sell at the Monday open, before costs
```

`r` does not include fees, slippage or the spread. The app labels it "before costs".

Worked example with invented prices: `C_fri` = 200, `P_obs` = 210 and `O_mon` = 240 give `m` = +5.00 %, `g` = +20.00 % and
`r` = +14.29 %. The **Verify** dialog in the app shows this calculation for each recorded weekend, with the receipt of the
candle file it comes from.

## 5. Which pool is measured: default and strict

A ticker can have several pools. Each weekend is measured on **one** pool; prices from different pools are never mixed.

1. Rank the candidate pools by USD volume of their candles that start in `[t_close − 5 min, t_open]` (ties: pool
   address).
2. **Default (fallback pool)**: walk that ranking and measure the first pool with no stale point. If every pool has
   a stale point, measure the top pool and exclude the weekend with its reasons.
3. **Strict**: always measure the top pool (`measureWeekend(…, { poolFallback: false })`).

The default rule reads only trade timestamps (is there a trade near each reference time?). It never looks at a price
or at `m`, `g`, `r`, so it cannot choose a pool for its result. A top pool with recent trades is always kept, and an
anomalous price on the measured pool excludes the weekend rather than moving on to another pool. In short, the rule
can turn an exclusion into a measurement on a thinner pool, but it never swaps one measurement for another.

The app uses the default and serves the strict result next to it: every weekend where they differ carries a `strict`
field, and each statistics block carries both versions and a `comparison` (`/api/board`, `/api/ticker`).

Limitation: a fallback pool is thinner, so its price is noisier. Each fallback weekend is labelled in the history table, and
the strict numbers are always available. `/methodology` shows both criteria per ticker and for each observation time.

## 6. Exclusion rules

A weekend enters the statistics only when it is `usable`: its three points are `ok` on the measured pool and it
passes the anomalous-price check. Excluded weekends stay in the history table with their reasons and partial metrics,
and every statistic reports how many were excluded and why. The rules were fixed from data availability and data
errors before any statistic was computed. None of them looks at whether a weekend's result is large or small.

| Reason (`ExclusionReason`) | Rule | Label in the app |
|---|---|---|
| `stale_c_fri` | last trade more than 10 min before the Friday-close candle | no trade within 10 min of the Friday close |
| `stale_p_obs` | last trade more than 60 min before the observation candle | no trade within 60 min of the observation time |
| `stale_o_mon` | last trade more than 10 min before the Monday-open candle | no trade within 10 min of the Monday open |
| `no_trades` | no candidate pool traded during the weekend window | no trades in any pool during the weekend window |
| `no_coverage` | the candles do not reach a reference point | candle data does not reach a reference point |
| `invalid_price` | non-positive or non-finite price | non-positive or non-finite price |
| `anomalous_price` | among the `ok` prices, max / min > 2 | prices more than 2× apart between two points (bad data, not a market move) |

A weekend can have more than one reason. With an earlier observation time `P_obs` falls in a quieter hour, so more weekends
are excluded as `stale_p_obs`.

**Anomalous price.** This rule catches data errors, for example one bad print in a pool on its launch weekend. The bound of 2
is far above any real move seen while the rule was set, so a large true gap stays in. It is checked on the measured pool
only, and it never makes the engine switch pool. Errors smaller than ×2 are not caught by it.

**Coverage note for the earlier observation times.** The recording stores the pools needed for the default observation (Sunday
19:00 ET): from the top pool down to the first one with no stale point. With an earlier observation time, the measured pool
can be stale at `P_obs` while lower-volume pools were not stored, so a fresher pool cannot be ruled out. Those weekends stay
excluded and carry a `coverage_note` that says so.

## 7. Extreme events: flagged, never excluded

`lib/gap/events.ts`, `lib/gap/stats.ts` (`summarizeVariants`, `aggregateVariants`).

Some weekends have a very large Monday gap explained by a verified corporate fact. They are real data, so they are
**not excluded**. They are flagged, and every statistic is shown twice:

- `all`: every usable weekend, the honest history with its tail;
- `withoutExtreme`: the same calculation without the flagged usable weekends, with its own `n`, percentiles, Wilson
  intervals and MAE;
- `setAside`: the flagged weekends removed, with their `m`, `g`, `r`, label and sources.

Always `all.n − withoutExtreme.n = setAside.length`. The list is curated by hand. A weekend enters it because a
verified corporate fact explains it, not because its number is large. Each entry has one neutral sentence (corporate
facts only, no motives), its sources (an SEC filing first when there is one) and the date the sources were checked.
The flag matches by ticker and weekend: other tickers on the same weekend are not flagged.

**Current list: one entry** (sources checked 2026-12-03).

- **NVDAx, weekend 2026-11-21** (Monday Nov 23, 2026): "On Sunday, Nov 22, 2026, NVIDIA's board reinstated Jensen Huang as
  President and CEO, effective immediately, after his resignation earlier in November; NVIDIA announced it on Monday, Nov
  23." Source: NVIDIA Corp., Form 8-K, filed Nov 23, 2026, Item 5.02, accepted on EDGAR at 08:57:54 ET.

A 5-minute candle cannot tell whether the first trade at a new price came before or after a filing inside the same candle.

### A second case: a weekend low can be a thin pool, not the market

A weekend low is not a Monday gap: `g` runs from the Friday close to the Monday open, and the low never enters the statistics.
A single 5-minute candle with a few dollars of volume can print a low far from the Friday close. For the weekend of
2026-12-05, `/methodology` shows for each affected token the low, the volume of the candle that printed it, how many candles
of that Saturday had trades, and whether the Monday gap of the same weekend stayed inside the ticker's own P5–P95
(`lib/gap/low-facts.ts`). No cause is claimed for any of the lows.

## 8. Statistics

`lib/gap/stats.ts`. Only `usable` weekends enter the numbers. Every statistic reports `n`, the number excluded with
their reasons, and how many usable weekends were measured on a fallback pool.

- **Proportions** ("Monday open above the Friday close": `g > 0`; "Monday open above the weekend price": `r > 0`;
  "above" means strictly greater) with a **Wilson score interval** at 95 % (z = 1.959963984540054).
- **Percentiles** P5, P50 and P95 by linear interpolation between order statistics (Hyndman–Fan type 7, the default
  in R and NumPy): `h = (n − 1)·q`, `x[⌊h⌋] + (h − ⌊h⌋)·(x[⌊h⌋+1] − x[⌊h⌋])`.
- **Worst and best case** with the weekend (and ticker) where they happened.
- **Does the weekend price tell you anything about Monday?** MAE of `m` as a forecast of `g` against the forecast
  "Monday opens at the Friday close": `MAE_m = mean |g − m|`, `MAE_0 = mean |g|`, `skill = 1 − MAE_m / MAE_0`
  (above 0: the weekend price is closer to the Monday open than the Friday close was).
- **Small sample**: a badge when `n < 20`.
- **Aggregates** pool the weekends of several tickers and are labelled as not independent: on the same weekend, the
  same news moves every stock, so the intervals of the aggregate are optimistic.

The engine is tested with hand-calculated cases on invented prices (`tests/unit/`): Wilson bounds, type-7 percentiles, MAE,
the split with and without extreme events, and the pool rules.

## 9. Position risk (wallet exposure)

`lib/wallet/exposure.ts`, `lib/solana/holdings.ts`.

- Value of a position: `V = amount_raw / 10^decimals × price_usd`. The price is the CoinGecko balance price, or the
  GeckoTerminal price of the token's largest stablecoin pool. Never `uiAmount × price`: `uiAmount` includes the
  Token-2022 [Scaled UI Amount](https://www.solana-program.com/docs/token-2022/extensions) multiplier and
  would overstate the position.
- Historical Monday-gap risk of a position: `V·P5(g)`, `V·min(g)` and `V·P50(g)` over the usable weekends of its
  ticker, with `n`, labelled "historical, not a prediction". For NVDAx the version without the extreme event is shown
  as well.
- Portfolio: for each weekend where every held ticker has a usable measurement, the change in dollars is `Σ V_i·g_i`.
  The app reports its P5, median and worst weekend with that joint `n`. It is computed over the same weekends for
  every position, not by adding per-position percentiles.
- Issuer controls are read from the mint account (Token-2022 extensions): pausable (and whether it is paused when
  read), permanent delegate, freeze authority, Scaled UI Amount multiplier and any scheduled change of it.
- The demo uses a labelled **example portfolio** (round made-up amounts, recorded prices, real recorded mint
  accounts). No wallet of a person is stored or shown.

## 10. Receipts and reproducibility

- Every CoinGecko and RPC response carries a receipt: endpoint, params, `fetched_at`, HTTP status, sha256 of the body and
  whether it came live or from the recording. Receipts stay with your recording; none is in this repository.
- Highlighted figures in the app have a **Verify** dialog: the formula, the calculation with its inputs (price, candle time,
  receipt), the sample (`n`, excluded by reason, fallback pools, set-aside weekends) and the source files.
- `npm run verify-snapshot` recomputes every hash of your recording and re-measures every weekend in `windows.json` from the
  stored candles.

## 11. Observed trading cost

`lib/gap/cost.ts` (pure formulas), `lib/data/trades.ts` and `lib/data/trades-aggregate.ts` (reading and reducing the
trades), `lib/ui/cost.ts` (what the app shows). `r` is a result before costs. This section measures what a trade of a
given size cost in the same pool and the same weekend windows. It is a measurement of past trades, not a quote.

**Data.** [`/onchain/networks/solana/pools/{pool}/trades/range`](https://docs.coingecko.com/reference/pool-trades-contract-address-range)
(Analyst plan or above) for the **measured pool** of every usable weekend, in two windows: **weekend** = Sunday
18:00-20:00 ET (the observation time ± 1 h) and **monday_open** = 09:30-10:00 ET. At most 12 pages of 300 trades per
window; a window that hits that cap is marked `complete: false`. Only weekends measured with the Sunday 19:00 ET observation
have a cost. Trades flagged `is_anomalous` are left out. The `trades/range` response lists the signer of every swap, so **no
trade body is stored**, not even in your own recording: `trades.json` keeps per-size-bucket aggregates and a receipt per page.

**Formula.** The price of each trade is the ratio of the amounts swapped, so
the pool fee and the price impact are inside it. An AMM publishes no bid and ask, so the midpoint is taken from the
trades themselves. For trade `i` with direction `d_i` (+1 a buy, the trader receives the stock; −1 a sell):

```
m_i = (VWAP of the buys + VWAP of the sells in the 120 s before trade i) / 2
e_i = 2 · d_i · (price_i − m_i) / m_i            effective spread of the trade
Ē_side = Σ usd_i · e_i / Σ usd_i                 volume-weighted, per side, over the trades of one size bucket
spread = (Ē_buy + Ē_sell) / 2        cost = max(0, spread / 2)        one-way cost of that size
```

Trades of the same second as `i` are never part of its midpoint (their order inside a second is unknown).

A simpler measure, the VWAP of the buys against the VWAP of the sells over the whole window, is dominated by the price moving
inside the window and can come out negative. The effective spread against a midpoint of the previous 120 s removes most of
that drift, and averaging the buy side and the sell side cancels what is left to first order (a rising price raises `e` on
buys and lowers it on sells).

**Size buckets and minimum sample.** A trade belongs to `$0-1k`, `$1k-5k`, `$5k-25k` or `> $25k` by its USD volume. A
bucket reports a spread only with **at least 5 buys and 5 sells that have a midpoint** (`MIN_TRADES_PER_SIDE`);
otherwise it is `insufficient_trades` and has no number, never an extrapolation from a smaller size. A negative spread
is kept as measured, `negative_spread` is set and the cost counts as 0. Across weekends the typical cost of a ticker is
the **median** spread (with P25 and P75) over the weekends with enough trades, with `n`; a net result uses that median
only when it rests on at least 3 weekends.

**Pool fee.** The fee is already inside every trade price, so the observed cost includes it, and the app says so next to the
number instead of adding a fee.

**Net result.** With a one-way entry cost `c_in` and exit cost `c_out`, buying at `P_obs` and selling at `O_mon` gives
`net = (1 + r)·(1 − c_out) / (1 + c_in) − 1`; selling at `P_obs` and buying back gives
`net = (1 − c_in) − (1 + r)·(1 + c_out)` (`netResult`). Sell-side convention (standard USD P&L): the ticket sells the
units worth `size_usd` at `P_obs` and buys **the same units** back at `O_mon`, so the gross result is `−r` of `size_usd`
(not `1/(1 + r) − 1`, which would be buying back the same dollars). `net_usd = size_usd × net` in both sides.

**Reading it.** Where the median spread is at or below 0, the trades cannot resolve a spread smaller than the price noise inside
two minutes; the app shows "≈ 0, below what trades can resolve", not "0.000 %". A bucket without enough trades returns `null`
and the app says "not enough trades": that is a result about liquidity, and for large sizes it is the usual one. One weekend
is noisy, which is why the typical value is a median with `n`.

## 12. Weekend ticket

`lib/ticket/ticket.ts`, `components/Ticket.tsx`. A ticket is a **paper trade** on a recorded weekend: ticker, side and
size in USD. Nothing is traded and no order is sent. It holds only what was known before: `C_fri`, `P_obs`, the observed
costs and the other weekends. The Monday open of its own weekend enters only when you press **Reveal Monday**
(`settleTicket`).

- Side by default from the sign of `m`: below the Friday close (discount) → buy at `P_obs` and sell at the open; above
  (premium) → sell and buy back the same units (P&L in USD as above: with `r = +20 %`, a $500 sell loses $100 before
  costs). Entry cost: this weekend's own Sunday window for the bucket of the size; if that bucket
  has no data, the ticker's median (≥ 3 weekends); otherwise "not enough trades" and no net result. Exit cost at the
  time of the ticket: the ticker's median Monday cost (the Monday window is not known yet). At settlement: that
  weekend's own Monday window.
- History of the same trade: the other usable weekends where `m` had the same sign, split by the size of |m| (< 0.5 %,
  0.5-1.5 %, 1.5-3 %, ≥ 3 %), each with `n`, median gross and net result and the worst case. The ticket's own weekend
  is left out. The loss at risk in dollars uses P5 (net and gross) and the worst weekend with its date, over all the
  other weekends.
- The ticket has a canonical JSON and its sha256 (`ticketExport`), computed without a wallet.
- Optional signature on **devnet** (`lib/solana/paperTicket.ts`): the memo is `weekend-gap:v1:<hash>` with
  `hash = sha256(canonicalJson(ticket))` (keys sorted, no spaces), the same `ticket_sha256` as the exported JSON. The
  `devnet_memo` field of the export (signature, slot) sits outside the hash. The wallet only signs; one SPL Memo
  instruction, no transfer; the app refuses a non-devnet genesis hash and any signed bytes with more than the memo and
  a compute budget. The page connects only to `https://api.devnet.solana.com` (CSP `connect-src`). Checking: read the
  transaction, recompute the hash of the JSON, compare with the memo and with the block time against the Monday open.
  On a recorded weekend the memo proves content and signing time, not that the ticket was placed before the open.
  Status: covered by tests against a fake devnet, and checked once on real devnet on 2026-12-08 by `npm run test:devnet`
  (test key, test ticket of TSLAx with synthetic costs): [transaction `2f17S1…ZorS`](https://explorer.solana.com/tx/2f17S1AGubo75oJJi3P7CanXDiaXERfEc59ypNge2x6iTNXK9P2kzNxCvXumYqqTNWhofcmGCY4MeiMYU413ZorS?cluster=devnet).
- Limits written on the ticket: historical, not a forecast, costs are those of past trades of a similar size, a larger
  or thinner trade can cost more.

## 13. Exit or hold, loss-limit sizing and a wallet without a key

`lib/wallet/exit.ts`, `lib/wallet/sizing.ts`, `lib/wallet/reader.ts`.

**Exit or hold.** For a position of value `V`, two measurements of the past in dollars, with no recommendation:

- *Cost of leaving now* = `V × max(0, median spread / 2)` for the bucket of `V`, over the recorded Sunday windows,
  with its `n` ("small sample" below 20). If no weekend had enough trades of that size the app says "not enough weekend
  trades at this size" and shows how many weekends failed; it never shows a number. With a median spread ≤ 0 it says
  "≈ $0, below what the weekend trades of this size can measure".
- *Monday gap if held* = `V·P5(g)`, `V·P50(g)`, `V·min(g)` with `n` (section 9).

It leaves out the cost of selling at the Monday open, taxes and the price at which anything would execute now. 

**Sizing to a loss limit.** If the largest loss you accept on one weekend in one position is `X`, and the basis gap is
`g < 0` (P5 of `g`, or the worst recorded weekend), then `max units = X / (price × |g|)` and `max value = X / |g|`.
The value does not depend on the price.
A basis with `g ≥ 0` sets no cap. Units are
`amount_raw / 10^decimals`; the app warns when a wallet's display amount includes the Scaled UI Amount multiplier. Monday
can gap further than any recorded weekend.

**Sizing after costs.** The loss of a weekend round trip of `N` units, entering at the one-way cost `c_e` and leaving at
the Monday open at `c_x`, is `N·price·[(1 + c_e) − (1 + g)(1 − c_x)] = N·price·(c_e + c_x(1 + g) − g)` (the convention of
`netResult`, section 11, side `buy_weekend`). So the cap after costs is

`N_c = X / (price × (c_e + c_x(1 + g) − g))`

with `c_e` the median one-way cost of the size tier in the weekend window (Sunday 18:00–20:00 ET) and `c_x` the median in
the Monday-open window (09:30–10:00 ET), each `max(0, median spread / 2)` over at least 3 weekends (the floor of the
ticket rows). The tier is the one of the size that fits *after* costs: every tier with both medians gives a candidate, a
candidate counts only if `N_c × price` falls in that tier, and the smallest one is kept (costs are not assumed to grow
with size). The app shows `N_c` as the figure, `N` before costs next to it, the tier, both costs with their `n` and the
dollar cost of the round trip, and judges "within / over" on `N_c`. When the tier of the size has no measured cost (for
example large sizes, section 11) it says "cost not included" with the tier and keeps `N`.
Slippage beyond the measured spread and the price of a real order are not included.

**Wallet without a key.** In `DATA_MODE=snapshot` (and in `auto` without a key) a pasted address is read from the Solana
RPC with `get*` calls only (`getTokenAccountsByOwner`, `getAccountInfo`), and valued at the prices recorded in the
snapshot. The page says "live amounts · recorded prices" and shows the date of the recorded prices. An RPC 429 or
timeout is reported as an error (503), not as "no tokens". `DATA_MODE=snapshot WALLET_RPC=off` disables the network (CI and tests).
Nothing is signed and no wallet of a person is stored.

## 14. Limitations

- **Onchain reference, not the official close.** `C_fri` and `O_mon` are token prices on Solana DEXs at the session
  boundaries, not the NYSE closing and opening prices. The token can trade away from the stock.
- **`O_mon` is the close of the 09:30–09:35 ET candle.** On a fast Monday the price can keep moving after it.
- **`r` is before costs.** The observed cost (section 11) is shown next to it, but it is an estimate from past trades of a
  similar size: a spread measured in 2-minute midpoints is noisy, large sizes have no measurement, and busy Monday windows
  are cut at 12 pages.
- **Fallback pools are thinner** (section 5). Strict numbers are always available next to the default ones.
- **5-minute resolution.** Within a candle, the order of trades is unknown.
- **Aggregates are not independent** (section 8).
- **Scaled UI Amount multiplier.** Wallets display `uiAmount`, which grows with the multiplier; the app values the raw amount.
  The engine does not adjust for a multiplier change that takes effect during a weekend.
- **Earlier observation times** can leave a few weekends excluded that a non-stored pool might have priced (section 6).
- **One recording in time.** Reserves, pool lists and multipliers are as of the recording date and change.
- **Live overlay: lightly checked.** While NYSE is closed and a key is set, `/api/live` measures the weekend in progress with
  the same engine and rules as the history, "as of now". It is tested on invented candles with a simulated clock, and was
  checked by hand against GeckoTerminal once, for two tickers, on Sunday Dec 6, 2026.

### Survivorship bias of the pool filter

A pool is a candidate if its reserve is at least `MIN_RESERVE_USD` **on the recording date**. A pool that was large in 2025
and has since drained below that is not scanned, so older weekends are measured only on pools that are still large today. The
direction of any bias in `g` is not known: the pool rule looks only at reserve and trade timestamps, not at results.

`lib/gap/survivorship.ts` and `lib/api/methodology.ts` bound it from the recording, and `/methodology` shows the result:

1. *Weekends it could add.* A pool that is not scanned can only add a weekend that is excluded today and falls on or after
   the day that pool was created.
2. *P5 band.* P5 of `g` if all of those weekends had the ticker's worst recorded `g`, and if all had its best (the type-7
   quantile is monotone in each value).
3. *One pool more or less.* How far P5 moves when each ticker is re-measured without one of its scanned pools, among the
   drops that leave at least 20 weekends.
4. *Higher thresholds.* The same engine with pools under $100k and $250k dropped.

What this does not bound: a `g` outside the recorded range on a rescued weekend, and the exact `g` those pools would have
given.
