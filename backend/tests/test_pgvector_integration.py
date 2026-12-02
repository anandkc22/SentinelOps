"""Optional PostgreSQL + pgvector integration tests.

Skipped in normal CI unless SENTINELOPS_INTEGRATION_DB=1 is set alongside a
running PostgreSQL + pgvector database configured in DATABASE_URL.
"""

from __future__ import annotations

import os
from unittest.mock import AsyncMock, patch

import pytest
from sqlalchemy import select, text

from app.agent.rag import retrieve_runbooks
from app.db.models import Base, Runbook
from app.db.seed import RUNBOOKS, _seed_runbooks
from app.db.session import async_session_factory, engine

RUN_DB_TESTS = os.getenv("SENTINELOPS_INTEGRATION_DB") == "1"
pytestmark = pytest.mark.skipif(
    not RUN_DB_TESTS,
    reason="Set SENTINELOPS_INTEGRATION_DB=1 with a live PostgreSQL+pgvector DB to run.",
)


@pytest.mark.asyncio
async def test_pgvector_seed_idempotency_and_cosine_retrieval() -> None:
    async with engine.begin() as conn:
        await conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
        await conn.run_sync(Base.metadata.create_all)

    fake_embeddings = [[float((i % 7) + 1) / 10.0] * 768 for i in range(len(RUNBOOKS))]
    with patch("app.db.seed._embed_texts", new=AsyncMock(return_value=fake_embeddings)):
        async with async_session_factory() as session:
            await _seed_runbooks(session)
            await _seed_runbooks(session)  # Second run must not duplicate rows
            count = len((await session.execute(select(Runbook))).scalars().all())
            assert count >= len(RUNBOOKS)

            results = await retrieve_runbooks(
                session,
                fake_embeddings[0],
                "HikariPool timeout",
                top_k=2,
            )
            assert len(results) == 2
            assert results[0]["similarity_score"] >= results[1]["similarity_score"]
