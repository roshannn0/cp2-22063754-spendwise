from __future__ import annotations

import calendar
import random
from datetime import date, datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from .config import settings
from .ml import anomalies, forecast, recommendation
from .models import AppUser, Budget, CatchUpReview, Favorite, Feedback, RecurringOccurrence, RecurringSchedule, Transaction

DEFAULT_CATEGORIES = {"Food": 350, "Transport": 180, "Housing": 600, "Study": 150, "Bills": 180, "Health": 100, "Other": 140}


def get_user(db: Session, user_id: str | None = None) -> AppUser:
    user_id = user_id or settings.demo_user_id
    user = db.get(AppUser, user_id)
    if not user:
        user = AppUser(id=user_id, display_name="Demo Student", email=settings.demo_email if user_id == settings.demo_user_id else None)
        db.add(user)
        db.commit()
        db.refresh(user)
    elif user_id == settings.demo_user_id and not user.email:
        user.email = settings.demo_email
        db.commit()
    return user


def current_budget(db: Session, user_id: str | None = None) -> Budget | None:
    user_id = user_id or settings.demo_user_id
    budget = db.scalar(select(Budget).where(Budget.user_id == user_id).order_by(Budget.created_at.desc()))
    if budget:
        refresh_budget_period(db, budget)
    return budget


def period_for_cadence(cadence: str, today: date | None = None) -> tuple[date, date]:
    today = today or date.today()
    if cadence == "weekly":
        start = today - timedelta(days=today.weekday())
        return start, start + timedelta(days=6)
    start = today.replace(day=1)
    end = today.replace(day=calendar.monthrange(today.year, today.month)[1])
    return start, end


def refresh_budget_period(db: Session, budget: Budget) -> Budget:
    cadence = budget.cadence or "monthly"
    # Move the existing budget into the current week or month.
    start, end = period_for_cadence(cadence)
    if budget.cadence != cadence or budget.period_start != start or budget.period_end != end:
        budget.cadence = cadence
        budget.period_start = start
        budget.period_end = end
        db.commit()
        db.refresh(budget)
    return budget


def transaction_read(t: Transaction) -> dict[str, Any]:
    return {"id": t.id, "occurred_at": t.occurred_at, "amount": t.amount, "direction": t.direction, "merchant": t.merchant, "category": t.category, "recurring": t.recurring, "correction_state": t.correction_state, "client_entry_id": t.client_entry_id, "capture_source": t.capture_source}


def budget_read(b: Budget) -> dict[str, Any]:
    return {"id": b.id, "period_start": b.period_start, "period_end": b.period_end, "cadence": b.cadence or "monthly", "monthly_limit": b.monthly_limit, "categories": b.categories or {}}


def settings_read(user: AppUser) -> dict[str, Any]:
    return {"display_name": user.display_name, "income_cadence": user.income_cadence, "income_amount": user.income_amount, "notifications_enabled": user.notifications_enabled, "notification_limit": user.notification_limit, "snooze_until": user.snooze_until, "consent_given": user.consent_given, "timezone": user.timezone, "catch_up_reminder_enabled": user.catch_up_reminder_enabled, "catch_up_reminder_day": user.catch_up_reminder_day, "catch_up_reminder_hour": user.catch_up_reminder_hour, "catch_up_reminder_minute": user.catch_up_reminder_minute}


def seed_demo(db: Session) -> None:
    user = get_user(db)
    if current_budget(db) or db.scalar(select(Transaction).where(Transaction.user_id == user.id)):
        return
    today = date.today()
    period_start, period_end = period_for_cadence("monthly", today)
    budget = Budget(user_id=user.id, period_start=period_start, period_end=period_end, cadence="monthly", monthly_limit=1700, categories=DEFAULT_CATEGORIES)
    db.add(budget)
    db.flush()
    user.income_cadence = "monthly"
    user.income_amount = 2400
    user.consent_given = True
    rng = random.Random(22063754)
    merchants = {"Food": ["Campus cafe", "Grocery market", "Food court"], "Transport": ["Rapid transit", "Ride share"], "Housing": ["Room rent"], "Study": ["Bookstore", "Printing shop"], "Bills": ["Mobile plan", "Utilities"], "Health": ["Pharmacy"], "Other": ["General store"]}
    category_weights = [("Food", 0.35), ("Transport", 0.14), ("Housing", 0.08), ("Study", 0.12), ("Bills", 0.08), ("Health", 0.06), ("Other", 0.17)]
    for i in range(24):
        day = rng.randint(1, max(1, today.day))
        occurred = datetime(today.year, today.month, day, rng.randint(8, 21), rng.randint(0, 59), tzinfo=timezone.utc)
        category = rng.choices([x[0] for x in category_weights], weights=[x[1] for x in category_weights])[0]
        amount = round(rng.uniform(12, 95) if category != "Housing" else rng.uniform(300, 550), 2)
        db.add(Transaction(user_id=user.id, budget_id=budget.id, occurred_at=occurred, amount=amount, direction="expense", merchant=rng.choice(merchants[category]), category=category, recurring=category in {"Housing", "Bills"} and i % 4 == 0))
    db.commit()


def trajectory(db: Session, user_id: str, budget: Budget | None, transactions: list[Transaction], predicted_total: float | None) -> list[dict[str, Any]]:
    if not budget:
        return []
    expenses = [t for t in transactions if t.direction == "expense" and budget.period_start <= t.occurred_at.date() <= budget.period_end]
    today = date.today()
    spent = 0.0
    points: list[dict[str, Any]] = []
    future_days = max(1, (budget.period_end - max(today, budget.period_start)).days)
    current_day = min(today, budget.period_end)
    spent_to_date = sum(float(t.amount) for t in expenses if t.occurred_at.date() <= current_day)
    for offset in range((budget.period_end - budget.period_start).days + 1):
        day = budget.period_start + timedelta(days=offset)
        spent += sum(float(t.amount) for t in expenses if t.occurred_at.date() == day)
        projected = None
        if predicted_total is not None and day >= current_day:
            # Spread the remaining estimate from spending to date to the period-end forecast.
            progress = (day - current_day).days / future_days
            projected = round(spent_to_date + max(0.0, predicted_total - spent_to_date) * min(1.0, progress), 2)
        points.append({"date": day, "current_spending": round(spent, 2), "projected_spending": projected, "budget_limit": round(float(budget.monthly_limit), 2)})
    return points


def active_transactions(budget: Budget | None, transactions: list[Transaction]) -> list[Transaction]:
    if not budget:
        return []
    return [
        transaction for transaction in transactions
        if transaction.budget_id == budget.id
        and budget.period_start <= transaction.occurred_at.date() <= budget.period_end
    ]


def gamification(transactions: list[Transaction], budget: Budget | None, timezone_name: str = "Asia/Kuala_Lumpur", *, history_transactions: list[Transaction] | None = None) -> dict[str, Any]:
    expenses = [t for t in transactions if t.direction == "expense"]
    expense_count = len(expenses)
    recurring_count = sum(1 for t in expenses if t.recurring)
    account_zone = ZoneInfo(timezone_name)
    today = datetime.now(account_zone).date()
    history = history_transactions if history_transactions is not None else transactions
    expense_days = {t.occurred_at.date() for t in history if t.direction == "expense"}
    cursor = today if today in expense_days else today - timedelta(days=1)
    streak_days = 0
    while cursor in expense_days:
        streak_days += 1
        cursor -= timedelta(days=1)
    completed = min(3, (1 if expense_count >= 1 else 0) + (1 if expense_count >= 5 else 0) + (1 if recurring_count >= 1 else 0))
    points = expense_count * 10 + recurring_count * 15 + completed * 25
    return {"points": points, "level": 1 + points // 100, "streak_days": streak_days, "completed_missions": completed, "missions": [
        {"id": "first-entry", "title": "Log your first entry", "detail": "Start your spending trail.", "progress": min(expense_count, 1), "target": 1, "complete": expense_count >= 1},
        {"id": "five-entries", "title": "Build a five-entry streak", "detail": "Add five entries to improve your forecast.", "progress": min(expense_count, 5), "target": 5, "complete": expense_count >= 5},
        {"id": "recurring-review", "title": "Mark a recurring commitment", "detail": "Identify a bill, rent, or subscription.", "progress": min(recurring_count, 1), "target": 1, "complete": recurring_count >= 1},
    ]}


def review_signals(db: Session, user_id: str, transactions: list[Transaction], budget: Budget) -> list[dict[str, Any]]:
    signals = anomalies(transactions, budget)
    ids = [str(signal["transaction_id"]) for signal in signals if signal["is_review"]]
    if not ids:
        return signals
    since = datetime.now(timezone.utc) - timedelta(days=7)
    snoozed = set(db.scalars(select(Feedback.item_id).where(
        Feedback.user_id == user_id, Feedback.item_type == "anomaly", Feedback.action == "snoozed",
        Feedback.created_at > since, Feedback.item_id.in_(ids),
    )))
    return [signal for signal in signals if str(signal["transaction_id"]) not in snoozed]


def app_state(db: Session, user_id: str | None = None) -> dict[str, Any]:
    user = get_user(db, user_id)
    budget = current_budget(db, user.id)
    all_transactions = list(db.scalars(select(Transaction).where(Transaction.user_id == user.id).order_by(Transaction.occurred_at.desc())))
    transactions = active_transactions(budget, all_transactions)
    forecast_result = None
    anomaly_result: list[dict[str, Any]] = []
    recommendation_result = None
    budget_status = None
    if budget:
        forecast_result = forecast(budget, transactions, user.income_amount, history_transactions=all_transactions)
        anomaly_result = review_signals(db, user.id, transactions, budget)
        recommendation_result = recommendation(forecast_result)
        if recommendation_result and user.snooze_until:
            snooze_until = user.snooze_until
            if snooze_until.tzinfo is None:
                snooze_until = snooze_until.replace(tzinfo=timezone.utc)
            if snooze_until > datetime.now(timezone.utc):
                recommendation_result = None
        spent = sum(t.amount for t in transactions if t.direction == "expense" and budget.period_start <= t.occurred_at.date() <= budget.period_end)
        budget_status = {"spent_to_date": round(spent, 2), "remaining_budget": round(budget.monthly_limit - spent, 2), "percent_used": round(spent / max(1, budget.monthly_limit) * 100, 1), "status": forecast_result["budget_status"]}
    predicted_total = forecast_result.get("predicted_end_of_month") if forecast_result else None
    return {"budget": budget_read(budget) if budget else None, "budget_status": budget_status, "forecast": forecast_result, "anomalies": anomaly_result, "recommendation": recommendation_result, "transactions": [transaction_read(t) for t in transactions], "settings": settings_read(user), "trajectory": trajectory(db, user.id, budget, transactions, predicted_total), "gamification": gamification(transactions, budget, user.timezone, history_transactions=all_transactions)}


def clear_user_data(db: Session, user_id: str | None = None) -> None:
    user_id = user_id or settings.demo_user_id
    db.execute(delete(Feedback).where(Feedback.user_id == user_id))
    schedule_ids = select(RecurringSchedule.id).where(RecurringSchedule.user_id == user_id)
    db.execute(delete(RecurringOccurrence).where(RecurringOccurrence.schedule_id.in_(schedule_ids)))
    db.execute(delete(RecurringSchedule).where(RecurringSchedule.user_id == user_id))
    db.execute(delete(Favorite).where(Favorite.user_id == user_id))
    db.execute(delete(CatchUpReview).where(CatchUpReview.user_id == user_id))
    db.execute(delete(Transaction).where(Transaction.user_id == user_id))
    db.execute(delete(Budget).where(Budget.user_id == user_id))
    user = get_user(db, user_id)
    user.consent_given = False
    user.income_cadence = None
    user.income_amount = None
    db.commit()
