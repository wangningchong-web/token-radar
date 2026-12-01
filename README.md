# token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/wangningchong-web/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/wangningchong-web/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar built for make.fun's "Build the best token launch radar" bounty. From the sealed DefiLlama snapshot it finds the protocols that record no token yet (and are not wrapped, staked, bridged or exchange products of a token that already trades), ranks them by an implied launch value derived from the snapshot's own figures, and shows a concrete farm plan for each one.

The value model: `implied = TVL × multiple × growth × age`. The multiple is the median market-cap-to-TVL ratio of live protocols in the same TVL band, blended with the protocol's category median (log-space, shrunk by sample size) and clamped to [0.005, 2]; growth tilts ±10% with seven-day TVL change; age adds a small premium for years tracked with no token. The dashboard is a static page (board, per-protocol detail view, filters, sortable columns) plus reference views for protocols whose token already trades and for excluded products.

## Run it

```sh
node main.ts
```

Reads the sealed snapshot (`/input/snapshot.json`, or `--input <path>`) and writes `board.json`, the dashboard with its data file, the screenshots, and `dossier.json` to the output directory (`$MAKEFUN_OUTPUT_DIR`, or `--output <dir>`, default `/output`). Node 22 standard library only; no network, no dependencies. Locally: `mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>`, then open `out/dashboard/index.html`.
