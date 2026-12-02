"""Application configuration loaded from environment variables."""

from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    """Central configuration sourced from .env file."""

    DATABASE_URL: str = "postgresql+asyncpg://sentinelops:sentinelops@db:5432/sentinelops"
    GEMINI_API_KEY: str = ""
    CORS_ORIGINS: list[str] = ["http://localhost:5173"]
    LLM_MODEL: str = "gemini-2.5-flash"
    LLM_FALLBACK_MODEL: str = "gemini-2.5-flash-lite"
    EMBEDDING_MODEL: str = "gemini-embedding-001"
    EMBEDDING_FALLBACK_MODEL: str = "gemini-embedding-2"
    EMBEDDING_DIM: int = 768

    @property
    def checkpoint_db_url(self) -> str:
        """PostgreSQL URL for psycopg (LangGraph checkpointer)."""
        return self.DATABASE_URL.replace("postgresql+asyncpg://", "postgresql://")

    model_config = {"env_file": ".env", "env_file_encoding": "utf-8"}


settings = Settings()
