# Token Launch Radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/traveller1974/makefun-token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/traveller1974/makefun-token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)


Token Launch Radar is an autonomous crypto radar and airdrop valuation engine entered in the make.fun `token-radar-01` competition. The radar systematically analyzes, scores, and ranks pre-token Web3 protocols by their implied token launch valuation using a sealed DefiLlama protocol universe snapshot, pairing each protocol with a customized, actionable 6-step farming strategy: capital is deployed in two tranches, and each plan carries numeric abort (-25% TVL) and unwind (-30% TVL) lines, a weekly session count and a modeled total gas range, all derived from snapshot fields.

## Methodology Summary

The valuation engine (`MODEL_VERSION = "radar-4"`) calibrates the entire price relationship directly from live-token peers with a robust hedonic log-linear regression, `ln(mcap) = alpha + beta * ln(tvl) + gamma_category`, fitted by Huber IRLS (10 fixed iterations, MAD-derived residual scale) over non-CEX peers with windowed TVL and market cap, and L2-ridge-shrunk category effects (`lambda = 6`) that pull sparse categories toward the global baseline — replacing Model v3's frozen sublinear exponent (0.85) and median-ratio comps with a jointly estimated, outlier-resistant TVL slope and per-category multiples. The implied launch value is then adjusted by asymmetric clamped 7-day TVL momentum (0.30 weight per point of gain vs 0.45 per point of loss over `[-60%, 120%]`), exponentially saturating protocol maturity `0.50 + 0.50 * (1 - exp(-age / 730))` over a 1,825-day horizon, a continuous data-completeness discount `0.80 + 0.20 * score` scoring change_7d, listing history, category, and chain coverage, and a logarithmic multi-chain breadth factor `1 + 0.05 * ln(chains)`. Pre-token bridges and wrapped or staked assets are intentionally retained across all 289 rankable rows in accordance with the competition field guide's "floor, never a ceiling" rule, as their TVL represents real locked economic value and the radar ranks implied launch valuation rather than protocol novelty. At the same time, the fitted peer slope and the multi-chain breadth factor naturally temper single-chain wrapped giants relative to broadly deployed multi-chain protocols without arbitrary category blacklists or hardcoded protocol names, and a deterministic rank-uniqueness pass guarantees strictly decreasing implied values across the board.

## How to Run

The radar runs on Node.js 22+ using standard library modules with zero runtime dependencies.

```bash
# Execute main entrypoint against a DefiLlama snapshot (e.g., ../input/snapshot.json from the unpacked kit)
node main.ts --input <path/to/snapshot.json>

# Or specify a custom output directory via environment variable or CLI argument
MAKEFUN_OUTPUT_DIR=out node main.ts --input <path/to/snapshot.json>
# or
node main.ts --input <path/to/snapshot.json> --output out
```

In the competition grader container environment, the runner executes:
```bash
node /bot/main.ts
```
which reads `/input/snapshot.json` and writes directly to `/output`.

## Viewing the Dashboard

1. `dashboard/index.html` loads `../data.js`, which is generated at runtime by `node main.ts` and is not tracked in the repository.
2. Opening `dashboard/index.html` directly from the repository workspace displays a short setup guidance message indicating that `data.js` has not been generated yet.
3. To view the live radar dashboard, first run `node main.ts --input <path/to/snapshot.json> --output out`, then open `out/dashboard/index.html` in your browser.

## Repository Layout

- `main.ts`: Primary runner script orchestrating data ingestion, board valuation modeling, dashboard data emission, asset synchronization, and dossier generation.
- `lib/model.ts`: Quantitative valuation model, protocol filter gates, comps calibrator, and automated 6-step farming plan generator.
- `dashboard/`: Static, zero-network dashboard web interface (`index.html`, `app.css`, `app.js`) designed under the strict 64 KB source budget.
- `board.json`: Output ranked board artifact detailing all scored pre-token protocols, their ranks, implied valuations, and step-by-step farm plans.
- `screenshots/`: High-resolution UI captures (`1-board.png`, `2-detail.png`, `3-filtered.png`) captured at 1440x900 for dossier evaluation.
- `dossier.json`: Sealed evaluation dossier packaging dashboard source files and verified screenshots using `vendor/makefun-board.ts`.
