from __future__ import annotations

import calendar
import logging
import math
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Any

import numpy as np

from .config import settings

logger = logging.getLogger(__name__)

MIN_ACTIVE_TRANSACTIONS_FOR_MODEL = 1
MIN_COMPLETED_PERIODS_FOR_MODEL = 2
MIN_TRAINING_EXAMPLES_FOR_MODEL = 1
MODEL_VALIDATION_FRACTION = 0.10

FEATURE_NAMES = [
    "days_elapsed",
    "days_remaining",
    "budget_limit",
    "spent_to_date",
    "percent_used",
    "spend_last_3d",
    "spend_last_7d",
    "average_daily_spend",
    "recurring_total",
    "top_category_share",
    "top_category_velocity",
    "income_amount",
]

FEATURE_LABELS = {
    "days_elapsed": "Days elapsed",
    "days_remaining": "Days remaining",
    "budget_limit": "Budget limit",
    "spent_to_date": "Spending to date",
    "percent_used": "Budget used",
    "spend_last_3d": "Recent 3-day spending",
    "spend_last_7d": "Recent 7-day spending",
    "average_daily_spend": "Average daily spending",
    "recurring_total": "Recurring commitments",
    "top_category_share": "Largest category share",
    "top_category_velocity": "Largest category pace",
    "income_amount": "Income amount",
}

CATEGORY_CODES = {
    "Food": 1,
    "Transport": 2,
    "Housing": 3,
    "Study": 4,
    "Bills": 5,
    "Health": 6,
    "Other": 7,
}


def _category_code(category: str) -> float:
    if category in CATEGORY_CODES:
        return float(CATEGORY_CODES[category])
    return float(sum((index + 1) * ord(character) for index, character in enumerate(category)) % 17)


def _snapshot(budget: Any, transactions: list[Any], as_of: date | None = None) -> dict[str, Any]:
    today = as_of or date.today()
    start = budget.period_start
    end = budget.period_end
    days_elapsed = max(1, min((today - start).days + 1, (end - start).days + 1))
    days_remaining = max(0, (end - today).days)
    expenses = [t for t in transactions if t.direction == "expense" and start <= t.occurred_at.date() <= end]
    spent = sum(float(t.amount) for t in expenses)
    by_category: dict[str, float] = defaultdict(float)
    for t in expenses:
        by_category[t.category] += float(t.amount)
    last_3 = sum(float(t.amount) for t in expenses if (today - t.occurred_at.date()).days < 3)
    last_7 = sum(float(t.amount) for t in expenses if (today - t.occurred_at.date()).days < 7)
    top_category, top_amount = (max(by_category.items(), key=lambda x: x[1]) if by_category else (None, 0.0))
    category_budget = float((budget.categories or {}).get(top_category, 0) or 0)
    top_velocity = top_amount / max(1, days_elapsed)
    return {
        "today": today,
        "cadence": getattr(budget, "cadence", None) or "monthly",
        "days_elapsed": days_elapsed,
        "days_remaining": days_remaining,
        "period_days": max(1, (end - start).days + 1),
        "budget_limit": float(budget.monthly_limit),
        "spent_to_date": spent,
        "percent_used": spent / max(1.0, float(budget.monthly_limit)),
        "spend_last_3d": last_3,
        "spend_last_7d": last_7,
        "average_daily_spend": spent / max(1, days_elapsed),
        "recurring_total": sum(float(t.amount) for t in expenses if t.recurring),
        "top_category": top_category,
        "top_category_amount": top_amount,
        "top_category_share": top_amount / max(1.0, spent),
        "top_category_velocity": top_velocity,
        "top_category_budget": category_budget,
        "transaction_count": len(expenses),
    }


def _feature_row(snapshot: dict[str, Any], income_amount: float | None = None) -> np.ndarray:
    return np.array([[snapshot.get(name, 0.0) if name != "income_amount" else float(income_amount or 0.0) for name in FEATURE_NAMES]])


def _period_for_date(day: date, cadence: str) -> tuple[date, date]:
    if cadence == "weekly":
        start = day - timedelta(days=day.weekday())
        return start, start + timedelta(days=6)
    start = day.replace(day=1)
    return start, day.replace(day=calendar.monthrange(day.year, day.month)[1])


def _build_training_data(
    budget: Any,
    transactions: list[Any],
    income_amount: float | None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, int]:
    groups: dict[tuple[date, date], list[Any]] = defaultdict(list)
    cadence = getattr(budget, "cadence", None) or "monthly"
    for transaction in transactions:
        if transaction.direction != "expense" or getattr(transaction, "correction_state", None) == "one_off":
            continue
        start, end = _period_for_date(transaction.occurred_at.date(), cadence)
        if end < budget.period_start:
            groups[(start, end)].append(transaction)

    rows: list[list[float]] = []
    targets: list[float] = []
    period_ids: list[int] = []
    for period_id, ((start, end), period_transactions) in enumerate(sorted(groups.items())):
        period_total = sum(float(t.amount) for t in period_transactions)
        period_budget = SimpleNamespace(
            period_start=start,
            period_end=end,
            monthly_limit=float(budget.monthly_limit),
            categories=budget.categories or {},
        )
        period_days = max(1, (end - start).days + 1)
        for fraction in (0.25, 0.5, 0.75):
            cutoff = start + timedelta(days=int((period_days - 1) * fraction))
            observed = [t for t in period_transactions if t.occurred_at.date() <= cutoff]
            if not observed:
                continue
            snapshot = _snapshot(period_budget, observed, as_of=cutoff)
            rows.append(_feature_row(snapshot, income_amount)[0].tolist())
            targets.append(period_total)
            period_ids.append(period_id)
    return np.asarray(rows, dtype=float), np.asarray(targets, dtype=float), np.asarray(period_ids, dtype=int), len(groups)


def _actual_training_data(budget: Any, transactions: list[Any], income_amount: float | None) -> tuple[np.ndarray, np.ndarray, int]:
    x_train, y_train, _, period_count = _build_training_data(budget, transactions, income_amount)
    return x_train, y_train, period_count


def _heuristic_forecast(snapshot: dict[str, Any]) -> float:
    daily = snapshot["average_daily_spend"]
    velocity = snapshot["spend_last_7d"] / 7 if snapshot["spend_last_7d"] else daily
    blended = daily * 0.65 + velocity * 0.35
    return max(snapshot["spent_to_date"], snapshot["spent_to_date"] + blended * snapshot["days_remaining"])


def _evidence(snapshot: dict[str, Any], prediction: float) -> list[dict[str, Any]]:
    evidence: list[dict[str, Any]] = []
    if snapshot["top_category"]:
        evidence.append({"label": f"{snapshot['top_category']} spending", "value": f"RM{snapshot['top_category_amount']:.2f}", "detail": "Largest category so far"})
    if snapshot["spend_last_7d"]:
        evidence.append({"label": "Recent 7-day pace", "value": f"RM{snapshot['spend_last_7d']:.2f}", "detail": "Observed spending in the latest 7 days"})
    evidence.append({"label": "Time remaining", "value": f"{snapshot['days_remaining']} days", "detail": "Days left in the selected budget period"})
    if snapshot["recurring_total"]:
        evidence.append({"label": "Recurring commitments", "value": f"RM{snapshot['recurring_total']:.2f}", "detail": "Marked recurring in your entries"})
    return evidence[:4]


def _model_candidates() -> dict[str, Any]:
    from sklearn.ensemble import RandomForestRegressor
    from xgboost import XGBRegressor

    return {
        "random-forest": RandomForestRegressor(
            n_estimators=200,
            min_samples_leaf=2,
            random_state=42,
            n_jobs=1,
        ),
        "xgboost": XGBRegressor(
            objective="reg:squarederror",
            n_estimators=80,
            max_depth=4,
            learning_rate=0.05,
            subsample=0.8,
            colsample_bytree=0.8,
            min_child_weight=3,
            reg_alpha=0.1,
            reg_lambda=1.0,
            random_state=42,
            n_jobs=1,
        ),
    }


def _fit_selected_model(
    x_train: np.ndarray,
    y_train: np.ndarray,
    period_ids: np.ndarray,
) -> tuple[Any, str, list[dict[str, Any]]]:
    candidates = _model_candidates()
    unique_periods = sorted(set(period_ids.tolist()))
    comparison: list[dict[str, Any]] = []

    if len(unique_periods) < 3:
        selected_name = "random-forest"
        selected_model = candidates[selected_name]
        selected_model.fit(x_train, y_train)
        comparison.append({
            "model": "random-forest",
            "role": "baseline",
            "selected": True,
            "evaluation": "Used as the conservative tree baseline because fewer than three completed periods were available for a holdout comparison.",
        })
        comparison.append({
            "model": "xgboost",
            "role": "advanced candidate",
            "selected": False,
            "evaluation": "Not selected because the account does not yet have enough completed periods for a reliable comparison.",
        })
        return selected_model, selected_name, comparison

    # Keep the newest whole periods aside to compare the models.
    validation_count = max(1, math.ceil(len(unique_periods) * MODEL_VALIDATION_FRACTION))
    validation_periods = unique_periods[-validation_count:]
    train_mask = ~np.isin(period_ids, validation_periods)
    validation_mask = np.isin(period_ids, validation_periods)
    if not train_mask.any() or not validation_mask.any():
        raise ValueError("Could not create a completed-period validation holdout")

    for name, model in candidates.items():
        model.fit(x_train[train_mask], y_train[train_mask])
        predictions = np.maximum(x_train[validation_mask, FEATURE_NAMES.index("spent_to_date")], model.predict(x_train[validation_mask]))
        actual = y_train[validation_mask]
        comparison.append({
            "model": name,
            "role": "baseline" if name == "random-forest" else "advanced candidate",
            "selected": False,
            "validation_mae_rm": round(float(np.mean(np.abs(actual - predictions))), 2),
            "split_policy": "chronological-90/10",
            "nominal_validation_fraction": MODEL_VALIDATION_FRACTION,
            "training_period_count": int(len(unique_periods) - validation_count),
            "validation_period_count": int(validation_count),
            "training_example_count": int(train_mask.sum()),
            "validation_example_count": int(validation_mask.sum()),
            "validation_periods": [int(period) for period in validation_periods],
            "validation_fraction": validation_count / len(unique_periods),
        })

    selected_name = min(comparison, key=lambda item: item["validation_mae_rm"])["model"]
    for item in comparison:
        item["selected"] = item["model"] == selected_name
    selected_model = candidates[selected_name]
    selected_model.fit(x_train, y_train)
    return selected_model, selected_name, comparison


def _shap_attributions(model: Any, feature_row: np.ndarray) -> list[dict[str, Any]]:
    import shap

    explainer = shap.TreeExplainer(model)
    values = np.asarray(explainer.shap_values(feature_row), dtype=float)
    if values.ndim == 3:
        values = values[0]
    contributions = values[0] if values.ndim == 2 else values
    if contributions.size != len(FEATURE_NAMES):
        raise ValueError("Unexpected SHAP feature count")

    ranked = sorted(
        ((feature, float(value)) for feature, value in zip(FEATURE_NAMES, contributions.tolist()) if abs(float(value)) > 1e-6),
        key=lambda item: abs(item[1]),
        reverse=True,
    )
    if not ranked:
        ranked = [(FEATURE_NAMES[0], 0.0)]
    result: list[dict[str, Any]] = []
    for feature, value in ranked[:5]:
        contribution = round(float(value), 2)
        direction = "increases" if value > 0 else "reduces" if value < 0 else "does not change"
        label = FEATURE_LABELS[feature]
        result.append({
            "feature": feature,
            "label": label,
            "contribution": contribution,
            "direction": direction,
            "detail": f"{label} {direction} the forecast by approximately RM{abs(contribution):.2f}.",
        })
    return result


def forecast(budget: Any, transactions: list[Any], income_amount: float | None, history_transactions: list[Any] | None = None) -> dict[str, Any]:
    actual = _snapshot(budget, transactions)
    usual = [t for t in transactions if getattr(t, "correction_state", None) != "one_off"]
    snapshot = actual if len(usual) == len(transactions) else _snapshot(budget, usual, as_of=actual["today"])
    one_off_total = actual["spent_to_date"] - snapshot["spent_to_date"]
    # Start with spending pace in case a trained forecast is unavailable.
    prediction = _heuristic_forecast(snapshot)
    model_used = "run-rate-baseline"
    explanation_method = "evidence-summary"
    forecast_status = "baseline"
    training_data_source = "current active-period entries"
    feature_attribution: list[dict[str, Any]] = []
    model_comparison: list[dict[str, Any]] = []
    training_periods = 0
    training_examples = 0
    history_transactions = transactions if history_transactions is None else history_transactions
    if snapshot["transaction_count"] >= MIN_ACTIVE_TRANSACTIONS_FOR_MODEL and history_transactions:
        try:
            x_train, y_train, period_ids, training_periods = _build_training_data(budget, history_transactions, income_amount)
            training_examples = len(x_train)
            if training_periods < MIN_COMPLETED_PERIODS_FOR_MODEL or training_examples < MIN_TRAINING_EXAMPLES_FOR_MODEL:
                raise ValueError("Not enough completed user periods for supervised training")
            model, model_name, model_comparison = _fit_selected_model(x_train, y_train, period_ids)
            feature_row = _feature_row(snapshot, income_amount)
            feature_attribution = _shap_attributions(model, feature_row)
            if not feature_attribution:
                raise ValueError("SHAP returned no feature contributions")
            prediction = float(max(snapshot["spent_to_date"], model.predict(feature_row)[0]))
            model_used = f"actual-history-{model_name}"
            explanation_method = "shap-tree-explainer"
            forecast_status = "trained"
            training_data_source = "this user's completed transaction history"
        except ValueError:
            forecast_status = "baseline_sparse_history"
            model_comparison = []
            training_periods = 0
            training_examples = 0
        except Exception:
            logger.exception("Model forecast failed; using the run-rate baseline")
            forecast_status = "baseline_model_error"
            model_used = "run-rate-baseline"
            explanation_method = "evidence-summary"
            feature_attribution = []
            model_comparison = []
            training_periods = 0
            training_examples = 0
    elif snapshot["transaction_count"] < MIN_ACTIVE_TRANSACTIONS_FOR_MODEL:
        forecast_status = "baseline_early_history"
    reliability = "Early history" if snapshot["transaction_count"] < 6 else ("Building confidence" if snapshot["transaction_count"] < 12 else "Established history")
    # Add one-offs already paid back into the total just once.
    prediction = max(actual["spent_to_date"], prediction + one_off_total)
    difference = prediction - snapshot["budget_limit"]
    status = "likely_exceeded" if difference > 0 else ("near_limit" if difference > -snapshot["budget_limit"] * 0.1 else "on_track")
    explanation = (
        f"The forecast is influenced mostly by {snapshot['top_category']} spending and the current daily pace."
        if snapshot["top_category"] else "Add a few regular expenses to build a more useful forecast."
    )
    evidence = _evidence(snapshot, prediction)
    if one_off_total > 0:
        explanation = "One-off expenses count in spending so far. The app leaves them out when estimating future spending."
        evidence.insert(0, {"label": "One-off expenses", "value": f"RM{one_off_total:.2f}", "detail": "Already spent. Left out of the future spending estimate."})
    return {
        "predicted_end_of_month": round(prediction, 2),
        "budget_limit": round(snapshot["budget_limit"], 2),
        "budget_difference": round(difference, 2),
        "budget_status": status,
        "reliability": reliability,
        "transaction_count": actual["transaction_count"],
        "days_remaining": snapshot["days_remaining"],
        "evidence": evidence,
        "feature_attribution": feature_attribution,
        "explanation_method": explanation_method,
        "explanation": explanation,
        "model_version": f"{settings.model_version}:{model_used}",
        "forecast_status": forecast_status,
        "training_data_source": training_data_source,
        "training_periods": training_periods,
        "training_examples": training_examples,
        "model_comparison": model_comparison,
        "generated_at": datetime.now(timezone.utc),
        "snapshot": {**snapshot, "spent_to_date": actual["spent_to_date"], "one_off_total": one_off_total},
    }


def _transaction_row(transaction: Any, snapshot: dict[str, Any]) -> list[float]:
    return [
        float(transaction.amount),
        float((snapshot["today"] - transaction.occurred_at.date()).days),
        1.0 if transaction.recurring else 0.0,
        _category_code(transaction.category),
        float(transaction.occurred_at.hour),
    ]


def anomalies(transactions: list[Any], budget: Any) -> list[dict[str, Any]]:
    snapshot = _snapshot(budget, transactions)
    expenses = [
        t for t in transactions
        if t.direction == "expense" and getattr(t, "correction_state", "unreviewed") not in {"normal", "resolved", "one_off"}
    ]
    if len(expenses) < 5:
        return []
    rows = np.array([_transaction_row(t, snapshot) for t in expenses])
    scores: np.ndarray
    try:
        from sklearn.ensemble import IsolationForest

        detector = IsolationForest(n_estimators=200, contamination="auto", max_samples="auto", random_state=42)
        detector.fit(rows)
        raw = -detector.decision_function(rows)
        scores = (raw - raw.min()) / max(1e-9, raw.max() - raw.min())
    except Exception:
        logger.exception("Isolation Forest failed; using the amount-deviation fallback")
        amounts = np.array([float(t.amount) for t in expenses])
        scores = np.abs(amounts - np.median(amounts)) / max(1, np.std(amounts))
        scores = np.clip(scores / max(1, scores.max()), 0, 1)
    threshold = float(np.quantile(scores, 0.85)) if len(scores) >= 6 else 0.8
    median_amount = max(1.0, float(np.median([float(e.amount) for e in expenses])))
    result = []
    for t, score in zip(expenses, scores):
        deviation = float(t.amount) / median_amount
        reason = f"RM{t.amount:.2f} is {deviation:.1f}x your recent median amount."
        if t.category != snapshot.get("top_category") and score >= threshold:
            reason += f" It is also outside your most common category pattern ({t.category})."
        result.append({"transaction_id": t.id, "anomaly_score": round(float(score), 3), "is_review": bool(score >= threshold), "reason": reason, "model_version": f"{settings.model_version}:isolation-forest"})
    return sorted(result, key=lambda x: x["anomaly_score"], reverse=True)


def recommendation(forecast_result: dict[str, Any]) -> dict[str, Any] | None:
    if forecast_result["budget_status"] == "on_track":
        return None
    snap = forecast_result["snapshot"]
    if snap.get("one_off_total") and not snap.get("top_category"):
        return None
    category = snap.get("top_category")
    over_budget = forecast_result["budget_status"] == "likely_exceeded"
    severity = "high" if over_budget else "caution"
    period_label = "weekly" if snap.get("cadence") == "weekly" else "monthly"
    prediction = forecast_result["predicted_end_of_month"]
    limit = forecast_result["budget_limit"]
    position = "above" if over_budget else "close to"
    forecast_source = (
        "The estimate uses patterns from your recorded spending history."
        if forecast_result["forecast_status"] == "trained"
        else "The estimate uses how quickly you have been spending so far."
    )
    message = (
        f"Review your {category} spending if you want to make room in your budget."
        if category else "Review your spending so far if you want to make room in your budget."
    )
    rationale = [
        f"Spendwise estimates that you will spend RM{prediction:.2f} by the end of this "
        f"budget period. That is {position} your RM{limit:.2f} {period_label} limit.",
        forecast_source,
    ]
    if category:
        rationale.append(f"Spendwise suggests {category} because it is your largest spending category "
                         "among the expenses used to estimate future spending.")
    if snap.get("one_off_total"):
        rationale.append("One-off purchases count once in the total. Spendwise does not expect them to repeat.")
    return {"id": "recommendation-current", "category": category, "severity": severity, "message": message, "rationale": rationale, "actions": ["accepted", "dismissed", "unhelpful", "snoozed"]}
