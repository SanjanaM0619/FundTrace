"""
Train an Isolation Forest anomaly detector on synthetic seeds 1..5,
evaluate rules-only, model-only, and hybrid on held-out seeds 6..8,
export model parameters for offline JS scoring, and score the 28 baseline accounts.

All data is synthetic.
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.ensemble import IsolationForest
from sklearn.metrics import average_precision_score

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "ml" / "data"
OUT_RESULTS = ROOT / "ml" / "results.json"
OUT_RESULTS_MD = ROOT / "ml" / "RESULTS.md"
OUT_MODEL_JSON = ROOT / "src" / "data" / "model.json"
OUT_SCORES_JSON = ROOT / "src" / "data" / "scores.json"

FEATURES = [
    "pass_through_ratio",
    "inflow_to_income",
    "near_limit_count",
    "fastest_hop_min",
    "in_degree",
    "out_degree",
    "days_dormant",
]

RANDOM_STATE = 42
N_ESTIMATORS = 200
MAX_SAMPLES = 256
CONTAMINATION = 0.06
HYBRID_WEIGHTS = {"rule": 0.85, "model": 0.15}
CAPACITY_PER_500 = 35  # Assumed investigator review capacity per 500-account batch


def load_seeds(seeds: list[int]) -> pd.DataFrame:
    frames = []
    for s in seeds:
        df = pd.read_csv(DATA_DIR / f"features-seed-{s}.csv")
        df["seed"] = s
        frames.append(df)
    return pd.concat(frames, ignore_index=True)


def normalize_rule(rule_risk: np.ndarray) -> np.ndarray:
    return np.clip(rule_risk / 100.0, 0.0, 1.0)


def normalize_iforest(raw_anomaly: np.ndarray, raw_min: float, raw_max: float) -> np.ndarray:
    span = raw_max - raw_min
    if span <= 1e-12:
        return np.zeros_like(raw_anomaly, dtype=float)
    return np.clip((raw_anomaly - raw_min) / span, 0.0, 1.0)


def recall_at_k(y_true: np.ndarray, y_score: np.ndarray, k: int) -> float:
    total_pos = int(y_true.sum())
    if total_pos == 0 or k <= 0:
        return 0.0
    order = np.argsort(-y_score, kind="mergesort")[: min(k, len(y_score))]
    return float(y_true[order].sum() / total_pos)


def precision_at_k(y_true: np.ndarray, y_score: np.ndarray, k: int) -> float:
    k_eff = min(k, len(y_score))
    if k_eff <= 0:
        return 0.0
    order = np.argsort(-y_score, kind="mergesort")[:k_eff]
    return float(y_true[order].sum() / k_eff)


def evaluate_scores(y_true: np.ndarray, y_score: np.ndarray, capacity: int) -> dict:
    k_pos = int(y_true.sum())
    return {
        "pr_auc": round(float(average_precision_score(y_true, y_score)), 4),
        "recall_at_k_pos": round(recall_at_k(y_true, y_score, k_pos), 4),
        "k_pos": k_pos,
        "recall_at_10": round(recall_at_k(y_true, y_score, 10), 4),
        "precision_at_capacity": round(precision_at_k(y_true, y_score, capacity), 4),
        "capacity": capacity,
    }


def _c_factor(n: int) -> float:
    if n > 2:
        return 2.0 * (math.log(n - 1.0) + 0.5772156649) - 2.0 * (n - 1.0) / n
    if n == 2:
        return 1.0
    return 0.0


def export_model_json(
    clf: IsolationForest,
    raw_min: float,
    raw_max: float,
    threshold: float,
) -> dict:
    trees = []
    for est, feat_idx in zip(clf.estimators_, clf.estimators_features_):
        t = est.tree_
        trees.append(
            {
                "features_map": [int(f) for f in feat_idx],
                "children_left": [int(x) for x in t.children_left],
                "children_right": [int(x) for x in t.children_right],
                "feature": [int(x) for x in t.feature],
                "threshold": [round(float(x), 8) for x in t.threshold],
                "n_node_samples": [int(x) for x in t.n_node_samples],
            }
        )
    return {
        "note": "IsolationForest trained on synthetic seeds 1..5 (offline artifact for JS scoring).",
        "features": FEATURES,
        "max_samples": int(clf.max_samples_),
        "c_max_samples": round(_c_factor(int(clf.max_samples_)), 8),
        "raw_min": round(float(raw_min), 8),
        "raw_max": round(float(raw_max), 8),
        "alert_threshold": round(float(threshold), 6),
        "hybrid_weights": HYBRID_WEIGHTS,
        "trees": trees,
    }


def main() -> None:
    train_df = load_seeds([1, 2, 3, 4, 5])
    test_df = load_seeds([6, 7, 8])
    base_df = pd.read_csv(DATA_DIR / "features-baseline.csv")

    X_train = train_df[FEATURES].to_numpy(dtype=float)
    X_test = test_df[FEATURES].to_numpy(dtype=float)
    X_base = base_df[FEATURES].to_numpy(dtype=float)

    clf = IsolationForest(
        n_estimators=N_ESTIMATORS,
        max_samples=MAX_SAMPLES,
        contamination=CONTAMINATION,
        random_state=RANDOM_STATE,
    )
    clf.fit(X_train)

    # Higher raw_anomaly = more anomalous (sklearn score_samples = -2**(-depth/c))
    raw_train = -clf.score_samples(X_train)
    raw_min = float(raw_train.min())
    raw_max = float(raw_train.max())

    # Threshold calibrated strictly on training seeds 1..5 at (1 - CONTAMINATION) quantile
    train_scores = normalize_iforest(raw_train, raw_min, raw_max)
    alert_threshold = float(np.quantile(train_scores, 1.0 - CONTAMINATION))

    raw_test = -clf.score_samples(X_test)
    model_test = normalize_iforest(raw_test, raw_min, raw_max)
    rule_test = normalize_rule(test_df["rule_risk"].to_numpy(dtype=float))
    hybrid_test = HYBRID_WEIGHTS["rule"] * rule_test + HYBRID_WEIGHTS["model"] * model_test

    y_test = test_df["is_fraud"].to_numpy(dtype=int)
    pooled_capacity = CAPACITY_PER_500 * 3

    pooled_metrics = {
        "rules_only": evaluate_scores(y_test, rule_test, pooled_capacity),
        "model_only": evaluate_scores(y_test, model_test, pooled_capacity),
        "hybrid": evaluate_scores(y_test, hybrid_test, pooled_capacity),
    }

    per_seed = {}
    for s in [6, 7, 8]:
        mask = (test_df["seed"] == s).to_numpy()
        y_s = y_test[mask]
        per_seed[f"seed_{s}"] = {
            "rules_only": evaluate_scores(y_s, rule_test[mask], CAPACITY_PER_500),
            "model_only": evaluate_scores(y_s, model_test[mask], CAPACITY_PER_500),
            "hybrid": evaluate_scores(y_s, hybrid_test[mask], CAPACITY_PER_500),
        }

    # Score the 28 baseline accounts
    raw_base = -clf.score_samples(X_base)
    model_base = normalize_iforest(raw_base, raw_min, raw_max)

    # Flat { accountId: score } map per FUNCTION_CONTRACTS.md Section 6
    # (static snapshot as of initial data; metadata lives in model.json & results.json)
    scores_payload = {}
    for acc_id, sc in zip(base_df["account_id"], model_base):
        scores_payload[str(acc_id)] = round(float(sc), 4)

    results_payload = {
        "note": "All data is synthetic. Trained on seeds 1..5 (2,500 accounts) and evaluated on held-out seeds 6..8 (1,500 accounts).",
        "model": {
            "algorithm": "IsolationForest",
            "random_state": RANDOM_STATE,
            "n_estimators": N_ESTIMATORS,
            "max_samples": MAX_SAMPLES,
            "contamination": CONTAMINATION,
            "features": FEATURES,
            "train_seeds": [1, 2, 3, 4, 5],
            "eval_seeds": [6, 7, 8],
            "train_rows": int(len(train_df)),
            "eval_rows": int(len(test_df)),
            "eval_positives": int(y_test.sum()),
            "alert_threshold_94th_pct_train": round(alert_threshold, 4),
        },
        "hybrid_definition": {
            "formula": "hybrid = 0.85 * clip(rule_risk / 100, 0, 1) + 0.15 * model_score",
            "weights": HYBRID_WEIGHTS,
        },
        "investigator_capacity_assumed": {
            "per_500_accounts": CAPACITY_PER_500,
            "pooled_3_eval_seeds": pooled_capacity,
            "rationale": "Assumes an investigator team can manually triage ~35 alerts per 500-account batch (7% capacity vs 6% planted fraud rate).",
        },
        "eval_pooled_seeds_6_to_8": pooled_metrics,
        "eval_per_seed": per_seed,
    }

    OUT_RESULTS.write_text(json.dumps(results_payload, indent=2) + "\n", encoding="utf-8")
    OUT_SCORES_JSON.write_text(json.dumps(scores_payload, indent=1) + "\n", encoding="utf-8")
    OUT_MODEL_JSON.write_text(
        json.dumps(export_model_json(clf, raw_min, raw_max, alert_threshold)) + "\n",
        encoding="utf-8",
    )

    md = f"""# Isolation Forest Evaluation Results (Synthetic Data)

> **Important**: All data in this benchmark is **100% synthetic** (`scripts/gen.mjs`). ML scores in `src/data/scores.json` are static **as of initial data** and do not update live in the frontend.

## Setup
- **Model**: `IsolationForest(n_estimators={N_ESTIMATORS}, max_samples={MAX_SAMPLES}, contamination={CONTAMINATION}, random_state={RANDOM_STATE})`
- **Features ({len(FEATURES)})**: `{", ".join(FEATURES)}`
- **Train split**: Seeds `1..5` (`{len(train_df)}` accounts, `{int(train_df["is_fraud"].sum())}` fraud)
- **Held-out evaluation split**: Seeds `6..8` (`{len(test_df)}` accounts, `{int(y_test.sum())}` fraud)
- **Hybrid score definition**: `hybrid = {HYBRID_WEIGHTS["rule"]} * clip(rule_risk / 100, 0, 1) + {HYBRID_WEIGHTS["model"]} * model_score`
- **Investigator capacity assumed**: `{CAPACITY_PER_500}` alerts per 500-account batch (`{pooled_capacity}` across pooled seeds 6–8)

## Held-Out Evaluation (Pooled Seeds 6–8, N = {len(test_df)}, Positives = {int(y_test.sum())})

| Approach | PR-AUC | Recall @ K={int(y_test.sum())} (Positives) | Recall @ K=10 | Precision @ Capacity ({pooled_capacity}) |
| --- | ---: | ---: | ---: | ---: |
| Rules-only | {pooled_metrics["rules_only"]["pr_auc"]:.4f} | {pooled_metrics["rules_only"]["recall_at_k_pos"]:.4f} | {pooled_metrics["rules_only"]["recall_at_10"]:.4f} | {pooled_metrics["rules_only"]["precision_at_capacity"]:.4f} |
| Model-only (IsolationForest) | {pooled_metrics["model_only"]["pr_auc"]:.4f} | {pooled_metrics["model_only"]["recall_at_k_pos"]:.4f} | {pooled_metrics["model_only"]["recall_at_10"]:.4f} | {pooled_metrics["model_only"]["precision_at_capacity"]:.4f} |
| Hybrid (`0.85*Rule + 0.15*ML`) | {pooled_metrics["hybrid"]["pr_auc"]:.4f} | {pooled_metrics["hybrid"]["recall_at_k_pos"]:.4f} | {pooled_metrics["hybrid"]["recall_at_10"]:.4f} | {pooled_metrics["hybrid"]["precision_at_capacity"]:.4f} |

## Baseline Scores (`src/data/scores.json`)
Top 5 anomaly scores on the 28 baseline accounts (`src/data/data.json`):
"""
    top_base = sorted(
        [(k, v) for k, v in scores_payload.items()],
        key=lambda x: -x[1],
    )[:5]
    for acc_id, sc in top_base:
        md += f"- `{acc_id}`: `{sc:.4f}`\n"
    OUT_RESULTS_MD.write_text(md, encoding="utf-8")

    print(json.dumps(pooled_metrics, indent=2))
    print("Alert threshold (94th pct train):", round(alert_threshold, 4))
    print("Top baseline scores:", top_base)


if __name__ == "__main__":
    main()
