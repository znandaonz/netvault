import logging
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    database_url: str = "postgresql+psycopg://netvault:change_me@localhost:5432/netvault_noc"
    redis_url: str = "redis://localhost:6379/0"
    jwt_secret: str = ""
    jwt_algorithm: str = "HS256"
    jwt_expire_minutes: int = 720
    credential_encryption_key: str = ""
    poll_interval_seconds: int = 120
    cpu_alert_threshold: float = 90.0
    memory_alert_threshold: float = 90.0
    device_timeout_seconds: int = 10
    log_level: str = "INFO"


settings = Settings()

logging.basicConfig(
    level=getattr(logging, settings.log_level.upper(), logging.INFO),
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
