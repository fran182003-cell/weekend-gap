# Weekend Gap

Tokenized stocks (xStocks such as NVDAx, TSLAx, SPYx) trade on Solana DEXs all weekend, while the stock market is closed. On
Monday at 09:30 New York time they jump to wherever the real stock opens. Weekend Gap measures that jump, weekend by weekend,
from onchain 5-minute candles. It shows what a weekend price did and did not tell you about Monday, what a trade cost, and how
many dollars a position had at risk.

![Weekend Gap: the NVDAx case, Reveal Monday, the weekend ticket and the wallet view](docs/media/weekend-gap.gif)

> **Not financial advice.** Weekend Gap is a measurement and paper-trading tool. Historical statistics are not predictions.
> Tokenized stocks carry issuer, liquidity and pause risk.

## The NVDAx case: weekend of 22–23 Nov 2026

On Sunday Nov 22, NVIDIA's board reinstated Jensen Huang as President and CEO, effective immediately. NVIDIA announced it on
Monday morning, before the stock market opened.

- **The weekend price missed it.** On Sunday at 19:00 ET, NVDAx traded about 8 % above its Friday close. On Monday at 09:30 ET
  it was about 27 % above. Whoever sold at the weekend price gave up most of the move.
- **The jump fits in one candle.** It came between 08:55 and 09:00 ET, the 5 minutes in which the filing was accepted on EDGAR
  (08:57:54 ET), half an hour before NYSE opened. A 5-minute candle cannot tell which came first.
- **The app keeps it, flagged.** It is a real move, so it is not excluded. It is marked as an extreme event, and every
  statistic is shown with and without it.

Source: NVIDIA Corp., Form 8-K, filed Nov 23, 2026, Item 5.02
([NVIDIA's 8-K filings on EDGAR](https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=0001045810&type=8-K)).

![Desk with the NVDAx case: Friday close, weekend price, the 08:55 ET candle and the Monday open](docs/screenshots/01-desk-nvdax-case.png)

## What it does

**Desk** (`/`): the seven tokenized stocks side by side for a past weekend. You see the Friday close and the weekend price
first; **Reveal Monday** then shows the Monday open and the result after the observed cost of a trade of each size.

![Desk after Reveal Monday, with the cost by trade size](docs/screenshots/02-desk-reveal-cost.png)

**Ticker** (`/t/NVDAx`): every weekend of one token (excluded ones with their reason), the weekend path, the Monday-morning
candles, statistics with their sample size and confidence interval, and a **paper weekend ticket** that shows how similar
weekends ended and what the trade would have lost in a bad one. Nothing is traded.

![Weekend ticket for NVDAx after Reveal Monday](docs/screenshots/03-ticket-reveal-devnet.png)

**Wallet** (`/wallet`, read-only): for a pasted or connected address, the Monday-gap risk of each position in dollars, what the
issuer can do to the token (pause, freeze, seize), the cost of leaving now against holding, and a size for a loss limit. The
capture shows the built-in example portfolio: made-up amounts, not a real wallet.

![Example position: Monday-gap risk, exit or hold, and sizing](docs/screenshots/04-wallet-exit-or-hold.png)

**Verify**: every highlighted figure opens a dialog with its formula, its inputs and the receipt of the response behind it
(endpoint, params, time, sha256), so you can check it against your own recording.

The captures and the GIF are images of the app running locally on 2026-12-07 data. Data provided by CoinGecko; on-chain data
provided by GeckoTerminal.

## Run it locally

You need Node.js ≥ 20.9 and your own CoinGecko API key on the **Analyst plan or above**: the trade history by time range needs
that plan, and so do candles older than six months.

```bash
git clone https://github.com/fran182003-cell/weekend-gap.git && cd weekend-gap
cp .env.example .env              # then set COINGECKO_PRO_API_KEY in .env
```

```bash
npm ci
npm run snapshot                  # records the weekends with your key: about 25 minutes, 16 MB on disk
npm run build && npm start        # http://localhost:3000
```

`npm run snapshot` can be stopped and started again: it does not repeat a request it already stored. Without a recording the
app also starts, and every page explains this step instead of showing figures. The key is read only on the server and never
reaches the browser.

## How the CoinGecko API is used

**Powered by [CoinGecko](https://www.coingecko.com).** Every price, weekend measurement and statistic is computed from
CoinGecko API responses. All calls go through one server-only client (`lib/cg/client.ts`, on the official SDK
`@coingecko/coingecko-typescript`) with a rate limiter, retries with backoff on 429 and 5xx, and a receipt per response.

| Endpoint | What it is used for |
|---|---|
| [`/onchain/networks/solana/pools/{pool}/ohlcv/minute`](https://docs.coingecko.com/reference/pool-ohlcv-contract-address) | The core data: 5-minute candles of every candidate pool in every weekend window. They give the Friday close, the weekend price, the Monday open, how old each price is, and which pool had the most volume. |
| [`/onchain/networks/solana/pools/{pool}/trades/range`](https://docs.coingecko.com/reference/pool-trades-contract-address-range) | Observed trading cost by trade size, from the swaps around the weekend price and around the Monday open. Only totals without addresses are kept. |
| [`/rwas/list`](https://docs.coingecko.com/reference/rwas-list), [`/rwas/{id}?tokens=true`](https://docs.coingecko.com/reference/rwas-id) | The real-world assets and the Solana mints of their tokenized versions. |
| [`/onchain/networks/solana/tokens/{mint}/pools`](https://docs.coingecko.com/reference/top-pools-contract-address), [`/pools/{pool}`](https://docs.coingecko.com/reference/pool-address) | The pools of each mint, with their reserve, and the details of the measured ones. |
| [`/onchain/wallets/{address}/balances`](https://docs.coingecko.com/reference/wallet-token-balances) | Balances and prices for the wallet page, cross-checked against the Solana RPC. |
| [`ohlcv/hour`, `ohlcv/day`](https://docs.coingecko.com/reference/pool-ohlcv-contract-address), [`/rwas/{id}/market_chart`](https://docs.coingecko.com/reference/rwas-id-market-chart) | Price-history charts on the ticker page. |

While NYSE is closed, a server with a key also shows the weekend in progress on the Desk, read live. Past weekends always come
from your recording, so a statistic does not change between two visits.

## How Solana is used

- **Token-2022 mints.** The app reads the mint account of each xStock and turns its extensions into plain words: the issuer can
  pause transfers, freeze an account or move tokens as permanent delegate.
- **Wallet positions.** Token accounts are read per mint (`getTokenAccountsByOwner`) and valued as raw amount × price. The
  displayed amount is not used, because it includes the Scaled UI Amount multiplier and would overstate the position.
- **Paper-ticket memo, on devnet only.** A connected wallet can sign one devnet transaction that holds an SPL Memo with the
  sha256 of the ticket. No tokens move. The app checks that the RPC is devnet before signing. The memo proves what the ticket
  said and when it was signed, not that it was placed before Monday. A real one, signed with a throwaway test key on 2026-12-08:
  [devnet transaction `2f17S1…ZorS`](https://explorer.solana.com/tx/2f17S1AGubo75oJJi3P7CanXDiaXERfEc59ypNge2x6iTNXK9P2kzNxCvXumYqqTNWhofcmGCY4MeiMYU413ZorS?cluster=devnet).

On mainnet, where the tokenized stocks live, the app only reads (`get*` calls). It never signs there.

## Architecture

```mermaid
flowchart LR
  CG[CoinGecko API<br/>your key] -->|npm run snapshot| REC[data/snapshot<br/>on your machine, ignored by git]
  RPC[Solana RPC<br/>read-only] -->|npm run snapshot| REC
  REC --> ENG[lib/gap<br/>measurement engine]
  CG -->|live, while NYSE is closed| ENG
  ENG --> API[app/api<br/>route handlers]
  RPC --> WAL[lib/wallet<br/>positions and risk]
  REC --> WAL
  WAL --> API
  API --> UI[Desk, ticker, wallet,<br/>methodology]
  UI -->|optional, devnet only| MEMO[SPL Memo<br/>ticket hash]
```

Next.js (App Router) and TypeScript. `lib/gap` is the measurement engine: pure functions with tests calculated by hand.
`lib/data` reads the recording, `lib/cg` is the CoinGecko client, `lib/live` measures the weekend in progress, and `lib/wallet`
and `lib/ticket` hold the position risk and the paper ticket.

## Methodology

Three prices per weekend, each the close of a 5-minute candle with a recent trade: `C_fri` (Friday close), `P_obs` (Sunday
19:00 ET by default) and `O_mon` (Monday open).

```
m = P_obs / C_fri − 1    weekend move
g = O_mon / C_fri − 1    Monday gap
r = O_mon / P_obs − 1    buy at the weekend price, sell at the Monday open, before costs
```

A weekend without a recent trade at one of the three points is excluded and counted, never interpolated. The pool rule, the
exclusions, the statistics, the observed cost and the sizing are in [`docs/METHODOLOGY.md`](./docs/METHODOLOGY.md). The page
`/methodology` shows the same rules with the counts of your recording.

## Data & limitations

- **No CoinGecko data in this repository.** The [CoinGecko API terms](https://www.coingecko.com/en/api_terms), section "Data
  Caching and Storage", restrict copying, storing and deriving from the data. So the repository has no recorded response, candle,
  price file or response hash. The tests use invented numbers.
- **No public demo.** Offering the app to other people would need the end-user agreement and the privacy policy that the same
  terms require in "User Agreement for your Products". I have not written them, so the app is meant to be run locally.
- **How to get the data back.** `npm run snapshot` records it with your own key and `npm run verify-snapshot` checks it
  ([`data/README.md`](./data/README.md)). Pool lists, reserves and prices describe the day you record, so your counts can differ
  from the captures above. What you record is subject to the CoinGecko terms and to your plan.
- **Thin pools.** A weekend low can be one candle with a few dollars of volume. The observed cost has enough trades only for
  small sizes; for the rest the app says "not enough trades".
- **Survivorship bias.** Pools are chosen by their reserve on the recording date, so a pool that was large in 2025 and has since
  drained is not measured. The methodology page shows how much this could move the results.
- **5-minute resolution.** The order of trades inside a candle is unknown.
- **The live view is lightly tested.** It has tests with a simulated clock, and I checked it by hand on one Sunday.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Development server |
| `npm run lint`, `npm run typecheck`, `npm test` | ESLint, TypeScript and unit tests; no key and no data needed |
| `npm run e2e` | Playwright tests, after a build and `npx playwright install chromium`. Without a recording they cover the first-run pages; with one, the whole app |
| `npm run demo` | Regenerates the screenshots from your recording |
| `npm run test:devnet` | Signs a paper-ticket memo on devnet with a throwaway key in `.keys/`; skips itself without network or devnet SOL |
| `npm run verify-snapshot` | Checks the hashes of your recording and measures every weekend again |
| `npm run check-bundle`, `npm run check-privacy` | No API key in the browser bundle; no personal wallet address in the repository |

Every setting is in [`.env.example`](./.env.example).

## About

Built during the CoinGecko × Superteam "Long Tail" hackathon, December 2026. This is an independent project, not made, endorsed
or sponsored by CoinGecko, NVIDIA or the xStocks issuer.

Code under the [MIT license](./LICENSE), Copyright (c) 2026 Francisco Sánchez Orozco. The license covers the code only. Data you
record with your own key stays under the CoinGecko API terms.
