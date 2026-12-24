from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, BeforeValidator, EmailStr, Field, StringConstraints, field_validator, model_validator


def currency_value(value):
    if isinstance(value, bool):
        raise ValueError("Enter a numeric amount, not a boolean.")
    return value


def currency_precision(value: float) -> float:
    if Decimal(str(value)).as_tuple().exponent < -2:
        raise ValueError("Use an amount with no more than two decimal places.")
    return value


DisplayName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
PositiveMoney = Annotated[float, Field(gt=0, allow_inf_nan=False), BeforeValidator(currency_value), AfterValidator(currency_precision)]
NonNegativeMoney = Annotated[float, Field(ge=0, allow_inf_nan=False), BeforeValidator(currency_value), AfterValidator(currency_precision)]


class SettingsRead(BaseModel):
    display_name: str
    income_cadence: str | None
    income_amount: float | None
    notifications_enabled: bool
    notification_limit: int
    snooze_until: datetime | None
    consent_given: bool
    timezone: str = "Asia/Kuala_Lumpur"
    catch_up_reminder_enabled: bool = False
    catch_up_reminder_day: int = 6
    catch_up_reminder_hour: int = 18
    catch_up_reminder_minute: int = 0


class SettingsUpdate(BaseModel):
    display_name: DisplayName | None = None
    income_cadence: str | None = None
    income_amount: NonNegativeMoney | None = None
    notifications_enabled: bool | None = None
    notification_limit: int | None = Field(default=None, ge=0, le=20)
    snooze_until: datetime | None = None
    consent_given: bool | None = None
    timezone: str | None = Field(default=None, min_length=1, max_length=64)
    catch_up_reminder_enabled: bool | None = None
    catch_up_reminder_day: int | None = Field(default=None, ge=0, le=6)
    catch_up_reminder_hour: int | None = Field(default=None, ge=0, le=23)
    catch_up_reminder_minute: int | None = Field(default=None, ge=0, le=59)

    @field_validator("display_name")
    @classmethod
    def reject_null_display_name(cls, value):
        if value is None:
            raise ValueError("Enter a nonempty display name.")
        return value


class BudgetUpdate(BaseModel):
    monthly_limit: PositiveMoney
    cadence: Literal["monthly", "weekly"] = "monthly"
    categories: dict[str, NonNegativeMoney] | None = None


class AuthRegister(BaseModel):
    display_name: DisplayName
    email: EmailStr = Field(min_length=5, max_length=255)
    password: str = Field(min_length=8, max_length=128)


class AuthLogin(BaseModel):
    email: str = Field(min_length=5, max_length=255)
    password: str = Field(min_length=1, max_length=128)


class UserRead(BaseModel):
    id: str
    display_name: str
    email: str | None
    is_demo: bool


class AuthResponse(BaseModel):
    token: str
    user: UserRead
    needs_onboarding: bool


class BudgetCreate(BaseModel):
    period_start: date
    period_end: date
    cadence: Literal["monthly", "weekly"] = "monthly"
    monthly_limit: PositiveMoney
    categories: dict[str, NonNegativeMoney] = Field(default_factory=dict)
    income_cadence: str | None = None
    income_amount: NonNegativeMoney | None = None
    consent_given: bool = False


class BudgetRead(BaseModel):
    id: int
    period_start: date
    period_end: date
    cadence: Literal["monthly", "weekly"]
    monthly_limit: float
    categories: dict[str, float]


class TransactionCreate(BaseModel):
    client_entry_id: str | None = Field(default=None, min_length=8, max_length=64)
    capture_source: Literal["manual", "favorite", "recurring", "catch_up"] = "manual"
    occurred_at: datetime
    amount: PositiveMoney
    direction: Literal["expense", "income"] = "expense"
    merchant: str = Field(default="", max_length=120)
    category: str = Field(min_length=1, max_length=64)
    recurring: bool = False
    one_off: bool = False


class TransactionUpdate(BaseModel):
    occurred_at: datetime | None = None
    amount: PositiveMoney | None = None
    direction: Literal["expense", "income"] | None = None
    merchant: str | None = Field(default=None, max_length=120)
    category: str | None = Field(default=None, min_length=1, max_length=64)
    recurring: bool | None = None
    one_off: bool | None = None
    resolve_review: bool = False


class TransactionRead(BaseModel):
    id: int
    occurred_at: datetime
    amount: float
    direction: str
    merchant: str
    category: str
    recurring: bool
    correction_state: str
    client_entry_id: str | None = None
    capture_source: str = "manual"


class FeedbackCreate(BaseModel):
    item_type: Literal["forecast", "anomaly", "recommendation"]
    item_id: str
    action: Literal["accepted", "dismissed", "unhelpful", "normal", "change_category", "flag_correction", "snoozed"]
    metadata: dict[str, Any] = Field(default_factory=dict)


class BudgetStatus(BaseModel):
    spent_to_date: float
    remaining_budget: float
    percent_used: float
    status: str


class ForecastRead(BaseModel):
    predicted_end_of_month: float | None
    budget_limit: float
    budget_difference: float | None
    budget_status: str
    reliability: str
    transaction_count: int
    days_remaining: int
    evidence: list[dict[str, Any]]
    feature_attribution: list[dict[str, Any]]
    explanation_method: str
    explanation: str
    model_version: str
    forecast_status: str
    generated_at: datetime
    training_data_source: str
    training_periods: int
    training_examples: int
    model_comparison: list[dict[str, Any]]


class AnomalyRead(BaseModel):
    transaction_id: int
    anomaly_score: float
    is_review: bool
    reason: str
    model_version: str


class RecommendationRead(BaseModel):
    id: str
    category: str | None
    severity: str
    message: str
    rationale: list[str]
    actions: list[str]


class TrajectoryPoint(BaseModel):
    date: date
    current_spending: float
    projected_spending: float | None
    budget_limit: float


class GamificationRead(BaseModel):
    points: int
    level: int
    streak_days: int
    completed_missions: int
    missions: list[dict[str, Any]]


class AppState(BaseModel):
    budget: BudgetRead | None
    budget_status: BudgetStatus | None
    forecast: ForecastRead | None
    anomalies: list[AnomalyRead]
    recommendation: RecommendationRead | None
    transactions: list[TransactionRead]
    settings: SettingsRead
    trajectory: list[TrajectoryPoint]
    gamification: GamificationRead


class FavoriteCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    amount: PositiveMoney | None = None
    category: str = Field(min_length=1, max_length=64)
    merchant: str = Field(default="", max_length=120)
    direction: Literal["expense", "income"] = "expense"
    sort_order: int = Field(default=0, ge=0)


class RecurringScheduleCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    amount: PositiveMoney
    category: str = Field(min_length=1, max_length=64)
    merchant: str = Field(default="", max_length=120)
    cadence: Literal["weekly", "monthly"]
    due_day: int = Field(ge=1, le=31)
    next_due_date: date
    timezone: str = Field(default="Asia/Kuala_Lumpur", max_length=64)


class RecurringScheduleUpdate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    amount: PositiveMoney
    category: str = Field(min_length=1, max_length=64)
    merchant: str = Field(default="", max_length=120)
    cadence: Literal["weekly", "monthly"]
    due_day: int = Field(ge=1, le=31)
    next_due_date: date
    timezone: str = Field(default="Asia/Kuala_Lumpur", max_length=64)
    active: bool = True


class RecurringConfirm(BaseModel):
    amount: PositiveMoney | None = None
    occurred_on: date | None = None


class CatchUpReviewCreate(BaseModel):
    week_start: date
    status: Literal["complete", "uncertain", "no_spending"]
    no_spending_days: list[date] = Field(default_factory=list, max_length=7)

    @model_validator(mode="after")
    def require_no_spending_dates(self):
        if self.status == "no_spending" and not self.no_spending_days:
            raise ValueError("Select at least one no-spending date.")
        return self


class CatchUpBatchCreate(BaseModel):
    entries: list[TransactionCreate] = Field(min_length=1, max_length=30)
