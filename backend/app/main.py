"""SentinelOps – FastAPI application entry-point."""

import logging
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.core.config import settings

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    """Startup: initialise LangGraph checkpointer + compile graph."""
    from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
    from sqlalchemy import text

    from app.agent.graph import build_graph
    from app.db.session import engine

    try:
        async with engine.begin() as conn:
            await conn.execute(
                text(
                    "ALTER TABLE IF EXISTS incidents "
                    "ADD COLUMN IF NOT EXISTS title VARCHAR(256)"
                )
            )
    except Exception as exc:  # noqa: BLE001
        logger.debug("Skipping optional incidents.title column check: %s", exc)

    async with AsyncPostgresSaver.from_conn_string(
        settings.checkpoint_db_url
    ) as checkpointer:
        await checkpointer.setup()
        app.state.checkpointer = checkpointer
        app.state.graph = build_graph(checkpointer)
        yield


app = FastAPI(
    title="SentinelOps",
    version="0.2.0",
    description="Autonomous Incident Triage & Remediation Copilot",
    lifespan=lifespan,
)

# -- CORS -------------------------------------------------------------------
origins: list[str] = list(
    {*settings.CORS_ORIGINS, "http://localhost:5173", "http://localhost:3000"}
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# -- Routers ----------------------------------------------------------------
from app.api.routes import router as api_router
from app.api.ws import ws_router

app.include_router(api_router)
app.include_router(ws_router)


# -- Health check -----------------------------------------------------------
@app.get("/health", tags=["ops"])
async def health() -> dict[str, str]:
    return {"status": "ok"}
