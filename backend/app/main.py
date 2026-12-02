"""SentinelOps – FastAPI application entry-point."""

import asyncio
import logging
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import SQLAlchemyError

from app.agent.guardrails import redact_log_secrets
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
            await conn.execute(
                text(
                    "ALTER TABLE IF EXISTS runbooks "
                    "ADD COLUMN IF NOT EXISTS category VARCHAR(64) NOT NULL DEFAULT 'general'"
                )
            )
            await conn.execute(
                text(
                    "ALTER TABLE IF EXISTS runbooks "
                    "ADD COLUMN IF NOT EXISTS environment VARCHAR(64) NOT NULL DEFAULT 'production'"
                )
            )
            await conn.execute(
                text(
                    "ALTER TABLE IF EXISTS runbooks "
                    "ADD COLUMN IF NOT EXISTS is_synthetic BOOLEAN NOT NULL DEFAULT TRUE"
                )
            )
            await conn.execute(
                text(
                    "ALTER TABLE IF EXISTS runbooks "
                    "ADD COLUMN IF NOT EXISTS embedding_model VARCHAR(64)"
                )
            )
    except Exception as exc:  # noqa: BLE001
        logger.debug("Skipping optional schema column checks: %s", exc)

    async with AsyncPostgresSaver.from_conn_string(
        settings.checkpoint_db_url
    ) as checkpointer:
        await checkpointer.setup()
        app.state.checkpointer = checkpointer
        app.state.graph = build_graph(checkpointer)
        try:
            yield
        finally:
            from app.api.routes import cancel_active_investigations

            await cancel_active_investigations()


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

# -- Structured error handlers ----------------------------------------------
@app.exception_handler(HTTPException)
async def http_exception_handler(_request: Request, exc: HTTPException) -> JSONResponse:
    msg = redact_log_secrets(str(exc.detail))
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": msg, "error": {"code": f"http_{exc.status_code}", "message": msg}},
    )


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(
    _request: Request, exc: RequestValidationError
) -> JSONResponse:
    return JSONResponse(
        status_code=422,
        content={
            "detail": exc.errors(),
            "error": {"code": "validation_error", "message": "Request validation failed."},
        },
    )


@app.exception_handler(SQLAlchemyError)
async def sqlalchemy_exception_handler(_request: Request, exc: SQLAlchemyError) -> JSONResponse:
    logger.error("Database error: %s", redact_log_secrets(str(exc)))
    msg = "Database temporarily unavailable."
    return JSONResponse(
        status_code=503,
        content={"detail": msg, "error": {"code": "database_unavailable", "message": msg}},
    )


@app.exception_handler(Exception)
async def unhandled_exception_handler(_request: Request, exc: Exception) -> JSONResponse:
    logger.exception("Unhandled server error: %s", redact_log_secrets(str(exc)))
    msg = "Internal server error."
    return JSONResponse(
        status_code=500,
        content={"detail": msg, "error": {"code": "internal_error", "message": msg}},
    )


# -- Routers ----------------------------------------------------------------
from app.api.routes import router as api_router
from app.api.ws import ws_router

app.include_router(api_router)
app.include_router(ws_router)


# -- Health checks ----------------------------------------------------------
@app.get("/health", tags=["ops"])
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/health/ready", tags=["ops"])
async def health_ready() -> JSONResponse:
    from sqlalchemy import text

    from app.db.session import async_session_factory

    try:
        async with async_session_factory() as session:
            await asyncio.wait_for(session.execute(text("SELECT 1")), timeout=3.0)
        return JSONResponse(status_code=200, content={"status": "ok", "database": "ok"})
    except Exception as exc:  # noqa: BLE001
        logger.warning("Readiness check failed: %s", redact_log_secrets(str(exc)))
        return JSONResponse(
            status_code=503,
            content={"status": "degraded", "database": "unavailable"},
        )
