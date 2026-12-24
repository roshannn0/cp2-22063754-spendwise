from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from typing import Annotated
from uuid import uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import Depends, FastAPI, Header, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .auth import hash_password, issue_session, normalize_email, revoke_token, user_for_token, verify_password
from .config import settings
from .db import Base, engine, ensure_legacy_auth_columns, get_db
from .ml import forecast
from .models import AppUser, Budget, CatchUpReview, Favorite, Feedback, RecurringOccurrence, RecurringSchedule, Transaction
from .schemas import AuthLogin, AuthRegister, AuthResponse, BudgetCreate, BudgetUpdate, FeedbackCreate, SettingsUpdate, TransactionCreate, TransactionUpdate, FavoriteCreate, RecurringScheduleCreate, RecurringScheduleUpdate, RecurringConfirm, CatchUpReviewCreate
from .services import active_transactions, app_state, budget_read, clear_user_data, current_budget, get_user, period_for_cadence, review_signals, seed_demo, settings_read, transaction_read


@asynccontextmanager
async def lifespan(_: FastAPI):
    Base.metadata.create_all(bind=engine)
    ensure_legacy_auth_columns()
    with next(get_db()) as db:
        get_user(db)
        if settings.seed_demo_data:
            seed_demo(db)
    yield


app = FastAPI(title="Predictive Budgeting API", version="0.2.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_credentials=True, allow_methods=["*"], allow_headers=["*"])


def raw_bearer(authorization: str | None) -> str | None:
    if not authorization or not authorization.lower().startswith("bearer "):
        return None
    return authorization.split(" ", 1)[1].strip()


def current_user(db: Session, authorization: str | None) -> AppUser:
    user = user_for_token(db, raw_bearer(authorization))
    if not user:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Sign in to continue.")
    return user


def get_current_user(authorization: Annotated[str | None, Header()] = None, db: Session = Depends(get_db)) -> AppUser:
    return current_user(db, authorization)


def user_read(user: AppUser) -> dict:
    return {"id": user.id, "display_name": user.display_name, "email": user.email, "is_demo": user.id == settings.demo_user_id}


def _mark_week_reviews_stale(db: Session, user_id: str, *dates: date) -> None:
    weeks = {day - timedelta(days=day.weekday()) for day in dates}
    if not weeks:
        return
    reviews = db.scalars(select(CatchUpReview).where(CatchUpReview.user_id == user_id, CatchUpReview.week_start.in_(weeks)))
    for review in reviews:
        review.needs_reconfirm = True


def _next_monthly_due(due: date, preferred_day: int) -> date:
    import calendar
    next_month_index = due.year * 12 + due.month
    year, month_zero = divmod(next_month_index, 12)
    month = month_zero + 1
    return date(year, month, min(preferred_day, calendar.monthrange(year, month)[1]))


def _advance_schedule(schedule: RecurringSchedule, due_date: date) -> None:
    if schedule.cadence == "weekly":
        schedule.next_due_date = due_date + timedelta(days=7)
    else:
        schedule.next_due_date = _next_monthly_due(due_date, schedule.due_day)


def _same_instant(left: datetime, right: datetime) -> bool:
    left_utc = left.replace(tzinfo=timezone.utc) if left.tzinfo is None else left.astimezone(timezone.utc)
    right_utc = right.replace(tzinfo=timezone.utc) if right.tzinfo is None else right.astimezone(timezone.utc)
    return left_utc == right_utc


def _reconcile_recurring_transaction(db: Session, user: AppUser, transaction: Transaction) -> None:
    if not transaction.client_entry_id or transaction.capture_source != "recurring":
        return
    occurrence = db.scalar(select(RecurringOccurrence).join(RecurringSchedule).where(
        RecurringOccurrence.client_entry_id == transaction.client_entry_id,
        RecurringSchedule.user_id == user.id,
    ).with_for_update(of=RecurringOccurrence))
    if not occurrence:
        return
    if occurrence.state == "skipped":
        raise HTTPException(409, "This scheduled payment was skipped and cannot be confirmed.")
    if occurrence.state == "confirmed" and occurrence.transaction_id != transaction.id:
        raise HTTPException(409, "This scheduled payment is already linked to another entry.")
    occurrence.state = "confirmed"
    occurrence.transaction_id = transaction.id
    schedule = db.get(RecurringSchedule, occurrence.schedule_id)
    if schedule and schedule.next_due_date <= occurrence.due_date:
        _advance_schedule(schedule, occurrence.due_date)


def auth_response(db: Session, user: AppUser, token: str) -> dict:
    return {"token": token, "user": user_read(user), "needs_onboarding": current_budget(db, user.id) is None}


@app.get("/api/health")
def health():
    return {"status": "ok", "service": "predictive-budgeting-api", "model_version": settings.model_version}


@app.post("/api/auth/register", response_model=AuthResponse)
def register(payload: AuthRegister, db: Session = Depends(get_db)):
    email = normalize_email(payload.email)
    if db.scalar(select(AppUser).where(AppUser.email == email)):
        raise HTTPException(409, "An account with that email already exists.")
    user = AppUser(id=f"user-{uuid4().hex}", display_name=payload.display_name.strip(), email=email, password_hash=hash_password(payload.password))
    db.add(user)
    db.commit()
    db.refresh(user)
    return auth_response(db, user, issue_session(db, user))


@app.post("/api/auth/login", response_model=AuthResponse)
def login(payload: AuthLogin, db: Session = Depends(get_db)):
    user = db.scalar(select(AppUser).where(AppUser.email == normalize_email(payload.email)))
    if not user or not verify_password(payload.password, user.password_hash):
        raise HTTPException(401, "Email or password is incorrect.")
    return auth_response(db, user, issue_session(db, user))


@app.post("/api/auth/demo", response_model=AuthResponse)
def demo_login(db: Session = Depends(get_db)):
    user = get_user(db)
    return auth_response(db, user, issue_session(db, user))


@app.get("/api/auth/me")
def me(authorization: Annotated[str | None, Header()] = None, db: Session = Depends(get_db)):
    user = current_user(db, authorization)
    return {"user": user_read(user), "needs_onboarding": current_budget(db, user.id) is None}


@app.post("/api/auth/logout")
def logout(authorization: Annotated[str | None, Header()] = None, db: Session = Depends(get_db)):
    revoke_token(db, raw_bearer(authorization))
    return {"logged_out": True}


@app.get("/api/state")
@app.get("/api/demo/state")
def state(user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    return app_state(db, user.id)


@app.get("/api/budgets")
def list_budgets(user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    return [budget_read(x) for x in db.scalars(select(Budget).where(Budget.user_id == user.id).order_by(Budget.created_at.desc()))]


@app.post("/api/budgets")
def create_budget(payload: BudgetCreate, user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    if sum(payload.categories.values()) > payload.monthly_limit * 1.05:
        raise HTTPException(400, "Category limits cannot be substantially higher than the monthly budget.")
    period_start, period_end = period_for_cadence(payload.cadence)
    user.income_cadence = payload.income_cadence
    user.income_amount = payload.income_amount
    user.consent_given = payload.consent_given
    budget = current_budget(db, user.id)
    if budget:
        budget.period_start = period_start
        budget.period_end = period_end
        budget.cadence = payload.cadence
        budget.monthly_limit = payload.monthly_limit
        budget.categories = payload.categories
    else:
        budget = Budget(user_id=user.id, period_start=period_start, period_end=period_end, cadence=payload.cadence, monthly_limit=payload.monthly_limit, categories=payload.categories)
        db.add(budget)
    db.commit()
    db.refresh(budget)
    return budget_read(budget)


@app.put("/api/budget")
def update_budget(payload: BudgetUpdate, user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    budget = current_budget(db, user.id)
    if not budget:
        raise HTTPException(404, "Create a budget before changing its settings.")
    if payload.categories is not None and sum(payload.categories.values()) > payload.monthly_limit * 1.05:
        raise HTTPException(400, "Category limits cannot be substantially higher than the budget amount.")
    period_start, period_end = period_for_cadence(payload.cadence)
    budget.period_start = period_start
    budget.period_end = period_end
    budget.cadence = payload.cadence
    budget.monthly_limit = payload.monthly_limit
    if payload.categories is not None:
        budget.categories = payload.categories
    db.commit()
    db.refresh(budget)
    return budget_read(budget)


@app.get("/api/transactions")
def list_transactions(user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    budget = current_budget(db, user.id)
    transactions = list(db.scalars(select(Transaction).where(Transaction.user_id == user.id).order_by(Transaction.occurred_at.desc())))
    return [transaction_read(x) for x in active_transactions(budget, transactions)]


@app.post("/api/transactions")
def create_transaction(payload: TransactionCreate, user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    budget = current_budget(db, user.id)
    if not budget:
        raise HTTPException(400, "Create a budget before adding a transaction.")
    if payload.occurred_at.date() > datetime.now(ZoneInfo(user.timezone)).date():
        raise HTTPException(400, "A transaction cannot be dated in the future.")
    if payload.one_off and (payload.direction != "expense" or payload.recurring):
        raise HTTPException(400, "A one-off entry must be a non-recurring expense.")
    # A sync retry can arrive after the original entry was already saved.
    if payload.client_entry_id:
        existing = db.scalar(select(Transaction).where(Transaction.user_id == user.id, Transaction.client_entry_id == payload.client_entry_id))
        if existing:
            identical = (
                _same_instant(existing.occurred_at, payload.occurred_at)
                and float(existing.amount) == float(payload.amount)
                and existing.direction == payload.direction
                and existing.merchant == payload.merchant.strip()
                and existing.category == payload.category.strip()
                and existing.recurring == payload.recurring
                and existing.capture_source == payload.capture_source
            )
            if not identical:
                raise HTTPException(409, "This saved entry identifier was already used for different details.")
            _reconcile_recurring_transaction(db, user, existing)
            db.commit()
            return transaction_read(existing)
    t = Transaction(user_id=user.id, budget_id=budget.id, occurred_at=payload.occurred_at, amount=payload.amount, direction=payload.direction, merchant=payload.merchant.strip(), category=payload.category.strip(), recurring=payload.recurring, client_entry_id=payload.client_entry_id, capture_source=payload.capture_source)
    if payload.one_off:
        t.correction_state = "one_off"
    db.add(t)
    try:
        db.flush()
        _reconcile_recurring_transaction(db, user, t)
        _mark_week_reviews_stale(db, user.id, payload.occurred_at.date())
        db.commit()
    except IntegrityError:
        db.rollback()
        if payload.client_entry_id:
            existing = db.scalar(select(Transaction).where(Transaction.user_id == user.id, Transaction.client_entry_id == payload.client_entry_id))
            if existing:
                identical = (
                    _same_instant(existing.occurred_at, payload.occurred_at)
                    and float(existing.amount) == float(payload.amount)
                    and existing.direction == payload.direction
                    and existing.merchant == payload.merchant.strip()
                    and existing.category == payload.category.strip()
                    and existing.recurring == payload.recurring
                    and existing.capture_source == payload.capture_source
                )
                if identical:
                    return transaction_read(existing)
                raise HTTPException(409, "This saved entry identifier was already used for different details.")
        raise
    db.refresh(t)
    return transaction_read(t)


@app.put("/api/transactions/{transaction_id}")
def update_transaction(transaction_id: int, payload: TransactionUpdate, user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    budget = current_budget(db, user.id)
    if not budget:
        raise HTTPException(404, "No active budget exists.")
    transaction = db.scalar(select(Transaction).where(Transaction.id == transaction_id, Transaction.user_id == user.id).with_for_update())
    if not transaction:
        raise HTTPException(404, "That transaction could not be found in this account.")
    if payload.occurred_at is not None and payload.occurred_at.date() > datetime.now(ZoneInfo(user.timezone)).date():
        raise HTTPException(400, "A transaction cannot be dated in the future.")
    old_date = transaction.occurred_at.date()
    was_expense = transaction.direction == "expense"
    changes = payload.model_dump(exclude_unset=True, exclude={"one_off", "resolve_review"})
    direction = changes.get("direction", transaction.direction)
    recurring = changes.get("recurring", transaction.recurring)
    if payload.one_off and (direction != "expense" or recurring):
        raise HTTPException(400, "A one-off entry must be a non-recurring expense.")
    for field, value in changes.items():
        setattr(transaction, field, value.strip() if isinstance(value, str) and field in {"merchant", "category"} else value)
    if payload.one_off:
        transaction.correction_state = "one_off"
    elif transaction.correction_state == "one_off":
        if payload.one_off is False or direction != "expense" or recurring:
            transaction.correction_state = "unreviewed"
    elif payload.resolve_review or (changes and transaction.correction_state in {"flagged", "category_review"}):
        transaction.correction_state = "resolved"
    if changes:
        _mark_week_reviews_stale(db, user.id, old_date, transaction.occurred_at.date())
    if was_expense and direction == "income":
        _skip_linked_occurrences(db, transaction.id)
    db.commit()
    db.refresh(transaction)
    return transaction_read(transaction)


def _skip_linked_occurrences(db: Session, transaction_id: int) -> None:
    occurrences = db.scalars(select(RecurringOccurrence).where(
        RecurringOccurrence.transaction_id == transaction_id,
    ).with_for_update()).all()
    for occurrence in occurrences:
        occurrence.transaction_id = None
        occurrence.state = "skipped"
    if occurrences:
        db.flush()


@app.delete("/api/transactions/{transaction_id}")
def delete_transaction(transaction_id: int, user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    budget = current_budget(db, user.id)
    transaction = db.scalar(select(Transaction).where(Transaction.id == transaction_id, Transaction.user_id == user.id))
    if not transaction:
        raise HTTPException(404, "That transaction could not be found in this account.")
    _skip_linked_occurrences(db, transaction.id)
    _mark_week_reviews_stale(db, user.id, transaction.occurred_at.date())
    db.delete(transaction)
    db.commit()
    return {"deleted": True, "transaction_id": transaction_id}


@app.get("/api/favorites")
def list_favorites(user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.scalars(select(Favorite).where(Favorite.user_id == user.id).order_by(Favorite.name))
    return [favorite_read(row) for row in rows]


def favorite_read(row: Favorite) -> dict:
    return {"id": row.id, "name": row.name, "amount": row.amount, "category": row.category, "merchant": row.merchant, "direction": row.direction, "sort_order": row.sort_order}


@app.post("/api/favorites")
def create_favorite(payload: FavoriteCreate, user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    row = Favorite(user_id=user.id, name=payload.name.strip(), amount=payload.amount, category=payload.category.strip(), merchant=payload.merchant.strip(), direction=payload.direction, sort_order=payload.sort_order)
    db.add(row)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "A favourite with that name already exists.")
    db.refresh(row)
    return favorite_read(row)


@app.put("/api/favorites/{favorite_id}")
def update_favorite(favorite_id: int, payload: FavoriteCreate, user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    row = db.scalar(select(Favorite).where(Favorite.id == favorite_id, Favorite.user_id == user.id))
    if not row:
        raise HTTPException(404, "Favourite not found.")
    for key, value in payload.model_dump().items():
        setattr(row, key, value.strip() if isinstance(value, str) else value)
    db.commit()
    return favorite_read(row)


@app.delete("/api/favorites/{favorite_id}")
def delete_favorite(favorite_id: int, user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    row = db.scalar(select(Favorite).where(Favorite.id == favorite_id, Favorite.user_id == user.id))
    if not row:
        raise HTTPException(404, "Favourite not found.")
    db.delete(row)
    db.commit()
    return {"deleted": True}


@app.post("/api/recurring-schedules")
def create_recurring_schedule(payload: RecurringScheduleCreate, user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    try:
        ZoneInfo(payload.timezone)
    except ZoneInfoNotFoundError:
        raise HTTPException(400, "Choose a valid time zone.")
    if payload.cadence == "weekly" and payload.due_day != payload.next_due_date.weekday() + 1:
        raise HTTPException(400, "For a weekly schedule, choose the weekday that matches the next due date (Monday is 1).")
    row = RecurringSchedule(user_id=user.id, name=payload.name.strip(), amount=payload.amount, category=payload.category.strip(), merchant=payload.merchant.strip(), cadence=payload.cadence, due_day=payload.due_day, preferred_weekday=payload.next_due_date.weekday() if payload.cadence == "weekly" else None, next_due_date=payload.next_due_date, timezone=payload.timezone)
    db.add(row)
    db.commit()
    db.refresh(row)
    return {"id": row.id, "name": row.name, "amount": row.amount, "category": row.category, "merchant": row.merchant, "cadence": row.cadence, "due_day": row.due_day, "next_due_date": row.next_due_date, "timezone": row.timezone, "active": row.active}


@app.get("/api/recurring-schedules")
def list_recurring_schedules(user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.scalars(select(RecurringSchedule).where(RecurringSchedule.user_id == user.id).order_by(RecurringSchedule.next_due_date))
    result = []
    for row in rows:
        today = datetime.now(ZoneInfo(row.timezone)).date()
        due_item = None
        if row.active and row.next_due_date <= today:
            occurrence = db.scalar(select(RecurringOccurrence).where(RecurringOccurrence.schedule_id == row.id, RecurringOccurrence.due_date == row.next_due_date))
            if not occurrence:
                db.add(RecurringOccurrence(schedule_id=row.id, due_date=row.next_due_date, client_entry_id=f"recurring-{row.id}-{row.next_due_date.isoformat()}"))
                try:
                    db.commit()
                except IntegrityError:
                    db.rollback()
            occurrence = db.scalar(select(RecurringOccurrence).where(RecurringOccurrence.schedule_id == row.id, RecurringOccurrence.due_date == row.next_due_date))
            if occurrence and occurrence.state == "due":
                due_item = {"occurrence_id": occurrence.id, "due_date": occurrence.due_date, "client_entry_id": occurrence.client_entry_id} if occurrence and occurrence.state == "due" else None
        result.append({"schedule_id": row.id, "name": row.name, "amount": row.amount, "category": row.category, "merchant": row.merchant, "cadence": row.cadence, "due_day": row.due_day, "next_due_date": row.next_due_date, "timezone": row.timezone, "active": row.active, "due": due_item})
    return result


@app.put("/api/recurring-schedules/{schedule_id}")
def update_recurring_schedule(schedule_id: int, payload: RecurringScheduleUpdate, user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    row = db.scalar(select(RecurringSchedule).where(RecurringSchedule.id == schedule_id, RecurringSchedule.user_id == user.id))
    if not row:
        raise HTTPException(404, "Recurring schedule not found.")
    try:
        ZoneInfo(payload.timezone)
    except ZoneInfoNotFoundError:
        raise HTTPException(400, "Choose a valid time zone.")
    if payload.cadence == "weekly" and payload.due_day != payload.next_due_date.weekday() + 1:
        raise HTTPException(400, "For a weekly schedule, choose the weekday that matches the next due date (Monday is 1).")
    for key, value in payload.model_dump().items():
        setattr(row, key, value.strip() if isinstance(value, str) and key in {"name", "merchant", "category"} else value)
    row.preferred_weekday = payload.next_due_date.weekday() if payload.cadence == "weekly" else None
    db.commit()
    return {"updated": True}


@app.post("/api/recurring-schedules/{schedule_id}/occurrences/{occurrence_id}/confirm")
def confirm_recurring_occurrence(schedule_id: int, occurrence_id: int, payload: RecurringConfirm | None = None, user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    schedule = db.scalar(select(RecurringSchedule).where(RecurringSchedule.id == schedule_id, RecurringSchedule.user_id == user.id))
    occurrence = db.scalar(select(RecurringOccurrence).where(RecurringOccurrence.id == occurrence_id, RecurringOccurrence.schedule_id == schedule_id).with_for_update())
    budget = current_budget(db, user.id)
    if not schedule or not occurrence or not budget:
        raise HTTPException(404, "Scheduled payment not found.")
    if occurrence.state == "skipped":
        raise HTTPException(409, "This scheduled payment was skipped and cannot be confirmed.")
    actual_date = payload.occurred_on if payload and payload.occurred_on else occurrence.due_date
    actual_amount = payload.amount if payload and payload.amount is not None else schedule.amount
    if occurrence.state == "confirmed" and occurrence.transaction_id:
        saved = db.get(Transaction, occurrence.transaction_id)
        if saved and (saved.amount != actual_amount or saved.occurred_at.date() != actual_date):
            raise HTTPException(409, "This scheduled payment was already confirmed with different details.")
        return transaction_read(saved)
    if actual_date > datetime.now(ZoneInfo(user.timezone)).date():
        raise HTTPException(400, "A scheduled payment cannot be dated in the future.")
    existing = db.scalar(select(Transaction).where(Transaction.user_id == user.id, Transaction.client_entry_id == occurrence.client_entry_id))
    if existing:
        if existing.amount != actual_amount or existing.occurred_at.date() != actual_date:
            raise HTTPException(409, "This scheduled payment identifier was already used for different details.")
        _reconcile_recurring_transaction(db, user, existing)
        db.commit()
        return transaction_read(existing)
    transaction = Transaction(user_id=user.id, budget_id=budget.id, occurred_at=datetime.combine(actual_date, datetime.min.time(), timezone.utc), amount=actual_amount, direction="expense", merchant=schedule.merchant, category=schedule.category, recurring=True, client_entry_id=occurrence.client_entry_id, capture_source="recurring")
    db.add(transaction)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        saved = db.scalar(select(Transaction).where(Transaction.user_id == user.id, Transaction.client_entry_id == occurrence.client_entry_id))
        if saved and saved.amount == actual_amount and saved.occurred_at.date() == actual_date:
            _reconcile_recurring_transaction(db, user, saved)
            db.commit()
            return transaction_read(saved)
        raise HTTPException(409, "This scheduled payment has already been recorded with different details.")
    _mark_week_reviews_stale(db, user.id, actual_date)
    occurrence.state = "confirmed"
    occurrence.transaction_id = transaction.id
    _advance_schedule(schedule, occurrence.due_date)
    db.commit()
    db.refresh(transaction)
    return transaction_read(transaction)


@app.post("/api/recurring-schedules/{schedule_id}/occurrences/{occurrence_id}/skip")
def skip_recurring_occurrence(schedule_id: int, occurrence_id: int, user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    schedule = db.scalar(select(RecurringSchedule).where(RecurringSchedule.id == schedule_id, RecurringSchedule.user_id == user.id))
    occurrence = db.scalar(select(RecurringOccurrence).where(RecurringOccurrence.id == occurrence_id, RecurringOccurrence.schedule_id == schedule_id).with_for_update())
    if not schedule or not occurrence:
        raise HTTPException(404, "Scheduled payment not found.")
    if occurrence.state == "confirmed":
        raise HTTPException(409, "A confirmed payment cannot be skipped.")
    if occurrence.state == "skipped":
        return {"skipped": True}
    occurrence.state = "skipped"
    _advance_schedule(schedule, occurrence.due_date)
    db.commit()
    return {"skipped": True}


@app.post("/api/catch-up")
def save_catch_up(payload: CatchUpReviewCreate, user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    if payload.week_start.weekday() != 0:
        raise HTTPException(400, "The review week must start on Monday.")
    week_end = payload.week_start + timedelta(days=6)
    expenses = list(db.scalars(select(Transaction).where(Transaction.user_id == user.id, Transaction.direction == "expense", Transaction.occurred_at >= datetime.combine(payload.week_start, datetime.min.time(), timezone.utc), Transaction.occurred_at < datetime.combine(week_end + timedelta(days=1), datetime.min.time(), timezone.utc))))
    if any(day < payload.week_start or day > week_end for day in payload.no_spending_days):
        raise HTTPException(400, "No-spending dates must be inside the selected week.")
    no_spending = {day.isoformat() for day in payload.no_spending_days}
    recorded_days = {row.occurred_at.date().isoformat() for row in expenses}
    if payload.status == "no_spending" and recorded_days.intersection(no_spending):
        raise HTTPException(409, "One or more selected no-spending days already have expense entries.")
    row = db.scalar(select(CatchUpReview).where(CatchUpReview.user_id == user.id, CatchUpReview.week_start == payload.week_start))
    if not row:
        row = CatchUpReview(user_id=user.id, week_start=payload.week_start, status=payload.status, no_spending_days=sorted(no_spending), needs_reconfirm=False)
        db.add(row)
    else:
        row.status = payload.status
        row.no_spending_days = sorted(no_spending)
        row.needs_reconfirm = False
        row.reviewed_at = datetime.now(timezone.utc)
    db.commit()
    return {"week_start": row.week_start, "week_end": week_end, "status": row.status, "no_spending_days": row.no_spending_days, "needs_reconfirm": row.needs_reconfirm, "reviewed_at": row.reviewed_at}


@app.get("/api/catch-up")
def get_catch_up(week_start: date, user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    if week_start.weekday() != 0:
        raise HTTPException(400, "week_start must be a Monday.")
    week_end = week_start + timedelta(days=6)
    rows = db.scalars(select(Transaction).where(Transaction.user_id == user.id, Transaction.occurred_at >= datetime.combine(week_start, datetime.min.time(), timezone.utc), Transaction.occurred_at < datetime.combine(week_end + timedelta(days=1), datetime.min.time(), timezone.utc)).order_by(Transaction.occurred_at))
    review = db.scalar(select(CatchUpReview).where(CatchUpReview.user_id == user.id, CatchUpReview.week_start == week_start))
    return {"week_start": week_start, "week_end": week_end, "transactions": [transaction_read(row) for row in rows], "review": None if not review else {"status": review.status, "no_spending_days": review.no_spending_days, "needs_reconfirm": review.needs_reconfirm}}


@app.get("/api/forecast")
def get_forecast(user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    budget = current_budget(db, user.id)
    if not budget:
        raise HTTPException(404, "No budget exists yet.")
    all_transactions = list(db.scalars(select(Transaction).where(Transaction.user_id == user.id)))
    transactions = active_transactions(budget, all_transactions)
    result = forecast(budget, transactions, user.income_amount, history_transactions=all_transactions)
    result.pop("snapshot", None)
    return result


@app.get("/api/anomalies")
def get_anomalies(user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    budget = current_budget(db, user.id)
    if not budget:
        return []
    transactions = list(db.scalars(select(Transaction).where(Transaction.user_id == user.id)))
    transactions = active_transactions(budget, transactions)
    return review_signals(db, user.id, transactions, budget)


@app.get("/api/settings")
def get_settings(user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    return settings_read(user)


@app.put("/api/settings")
def update_settings(payload: SettingsUpdate, user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    if payload.timezone is not None:
        try:
            ZoneInfo(payload.timezone)
        except ZoneInfoNotFoundError:
            raise HTTPException(400, "Choose a valid time zone.")
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(user, field, value)
    db.commit()
    db.refresh(user)
    return settings_read(user)


@app.post("/api/feedback")
def create_feedback(payload: FeedbackCreate, user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    if payload.item_type == "anomaly":
        try:
            transaction = db.scalar(select(Transaction).where(Transaction.id == int(payload.item_id), Transaction.user_id == user.id).with_for_update())
        except ValueError:
            transaction = None
        if not transaction or transaction.direction != "expense":
            raise HTTPException(404, "That expense could not be found in this account.")
        if transaction.correction_state != "one_off":
            transaction.correction_state = {
                "normal": "normal",
                "change_category": "category_review",
                "flag_correction": "flagged",
                "snoozed": "snoozed",
            }.get(payload.action, transaction.correction_state)
    if payload.item_type != "anomaly" and payload.action == "snoozed":
        user.snooze_until = datetime.now(timezone.utc) + timedelta(days=7)
    db.add(Feedback(user_id=user.id, item_type=payload.item_type, item_id=str(transaction.id) if payload.item_type == "anomaly" else payload.item_id, action=payload.action, metadata_json=payload.metadata))
    db.commit()
    return {"recorded": True, "action": payload.action, "applied_to_transaction": payload.item_type == "anomaly"}


@app.get("/api/data/export")
def export_data(user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    return {"user": settings_read(user), "budgets": [budget_read(x) for x in db.scalars(select(Budget).where(Budget.user_id == user.id))], "transactions": [transaction_read(x) for x in db.scalars(select(Transaction).where(Transaction.user_id == user.id))], "exported_at": datetime.now(timezone.utc)}


@app.delete("/api/data")
def delete_data(user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    clear_user_data(db, user.id)
    return {"deleted": True, "message": "Your budget, transactions, and feedback were deleted."}


@app.post("/api/demo/reset")
def reset_demo(user: AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    clear_user_data(db, user.id)
    if user.id == settings.demo_user_id:
        seed_demo(db)
    return app_state(db, user.id)
