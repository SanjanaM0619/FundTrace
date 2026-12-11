# Isolation Forest Evaluation Results (Synthetic Data)

> **Important**: All data in this benchmark is **100% synthetic** (`scripts/gen.mjs`). ML scores in `src/data/scores.json` are static **as of initial data** and do not update live in the frontend.

## Setup
- **Model**: `IsolationForest(n_estimators=200, max_samples=256, contamination=0.06, random_state=42)`
- **Features (7)**: `pass_through_ratio, inflow_to_income, near_limit_count, fastest_hop_min, in_degree, out_degree, days_dormant`
- **Train split**: Seeds `1..5` (`2500` accounts, `150` fraud)
- **Held-out evaluation split**: Seeds `6..8` (`1500` accounts, `90` fraud)
- **Hybrid score definition**: `hybrid = 0.85 * clip(rule_risk / 100, 0, 1) + 0.15 * model_score`
- **Investigator capacity assumed**: `35` alerts per 500-account batch (`105` across pooled seeds 6–8)

## Held-Out Evaluation (Pooled Seeds 6–8, N = 1500, Positives = 90)

| Approach | PR-AUC | Recall @ K=90 (Positives) | Recall @ K=10 | Precision @ Capacity (105) |
| --- | ---: | ---: | ---: | ---: |
| Rules-only | 0.9952 | 0.9667 | 0.1111 | 0.8571 |
| Model-only (IsolationForest) | 0.2623 | 0.2000 | 0.0333 | 0.2000 |
| Hybrid (`0.85*Rule + 0.15*ML`) | 0.9967 | 0.9667 | 0.1111 | 0.8571 |

## Baseline Scores (`src/data/scores.json`)
Top 5 anomaly scores on the 28 baseline accounts (`src/data/data.json`):
- `A05`: `0.9928`
- `A11`: `0.9395`
- `A12`: `0.8956`
- `A14`: `0.8585`
- `A06`: `0.8112`
