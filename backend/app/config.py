from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    database_url: str = "sqlite:///./data/budget_app.db"
    seed_demo_data: bool = True
    demo_user_id: str = "demo-user"
    demo_email: str = "demo@spendwise.local"
    auth_token_days: int = 30
    model_version: str = "prototype-0.1.0"

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")


settings = Settings()
