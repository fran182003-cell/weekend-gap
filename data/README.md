# Recorded data

This repository contains **no market data**: no CoinGecko or GeckoTerminal response, no price, no candle, no hash of a response
and no file derived from them. The [CoinGecko API terms](https://www.coingecko.com/en/api_terms), section 6 ("Data Caching and
Storage"), restrict copying, storing and deriving from the data.

`npm run snapshot` records the data on your machine with your own key (`COINGECKO_PRO_API_KEY`, Analyst plan or above):

| Path | What it is |
|---|---|
| `snapshot/<YYYY-MM-DD>/` | Every response used by the app, its receipts (`manifest.json`), the per-weekend pool index (`windows.json`) and the cost aggregates without addresses (`trades.json`) |
| `snapshot/latest` | One line of text with the folder the app serves (`SNAPSHOT_DIR` overrides it) |

Git ignores both. What you record is subject to the CoinGecko API terms and to your plan, including how long you may keep it;
to delete it, remove `data/snapshot/<YYYY-MM-DD>/`.

`npm run verify-snapshot` checks the hashes and sizes of a recording and measures every weekend again from the stored candles.
