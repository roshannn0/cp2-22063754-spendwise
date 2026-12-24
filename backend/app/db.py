from collections.abc import Generator

from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import settings


class Base(DeclarativeBase):
    pass


connect_args = {"check_same_thread": False} if settings.database_url.startswith("sqlite") else {}
engine = create_engine(settings.database_url, connect_args=connect_args, pool_pre_ping=True)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def get_db() -> Generator[Session, None, None]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def ensure_legacy_auth_columns(bind=engine) -> None:
    columns = {column["name"] for column in inspect(bind).get_columns("users")}
    with bind.begin() as connection:
        if "email" not in columns:
            connection.execute(text("ALTER TABLE users ADD COLUMN email VARCHAR(255)"))
        if "password_hash" not in columns:
            connection.execute(text("ALTER TABLE users ADD COLUMN password_hash VARCHAR(255)"))
        budget_columns = {column["name"] for column in inspect(bind).get_columns("budgets")}
        if "cadence" not in budget_columns:
            connection.execute(text("ALTER TABLE budgets ADD COLUMN cadence VARCHAR(16) DEFAULT 'monthly'"))
        transaction_columns = {column["name"] for column in inspect(bind).get_columns("transactions")}
        if "client_entry_id" not in transaction_columns:
            connection.execute(text("ALTER TABLE transactions ADD COLUMN client_entry_id VARCHAR(64)"))
        if "capture_source" not in transaction_columns:
            connection.execute(text("ALTER TABLE transactions ADD COLUMN capture_source VARCHAR(32) NOT NULL DEFAULT 'manual'"))
        if "timezone" not in columns:
            connection.execute(text("ALTER TABLE users ADD COLUMN timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kuala_Lumpur'"))
        for column, definition in {
            "catch_up_reminder_enabled": "BOOLEAN NOT NULL DEFAULT false",
            "catch_up_reminder_day": "INTEGER NOT NULL DEFAULT 6",
            "catch_up_reminder_hour": "INTEGER NOT NULL DEFAULT 18",
            "catch_up_reminder_minute": "INTEGER NOT NULL DEFAULT 0",
        }.items():
            if column not in columns:
                connection.execute(text(f"ALTER TABLE users ADD COLUMN {column} {definition}"))
        connection.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS uq_transaction_user_client_entry ON transactions(user_id, client_entry_id)"))
        favorite_columns = {column["name"] for column in inspect(bind).get_columns("favorites")}
        if "sort_order" not in favorite_columns:
            connection.execute(text("ALTER TABLE favorites ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0"))
        schedule_columns = {column["name"] for column in inspect(bind).get_columns("recurring_schedules")}
        if "preferred_weekday" not in schedule_columns:
            connection.execute(text("ALTER TABLE recurring_schedules ADD COLUMN preferred_weekday INTEGER"))
