"""Unit and integration tests for RAG retrieval, cosine distance math, metadata ranking, and IR evals."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest

from app.agent import graph as agent_graph
from app.agent.rag import (
    MAX_COSINE_DISTANCE,
    SIMILARITY_THRESHOLD,
    build_embedding_document,
    compute_metadata_boost,
    cosine_distance_to_similarity,
    extract_supporting_passage,
    retrieve_runbooks,
    similarity_to_cosine_distance,
)
from app.core.gemini import _prepare_embedding_request
from app.db.seed import RUNBOOKS
from evals.benchmark import (
    evaluate_retrieval,
    precision_at_k,
    recall_at_k,
    reciprocal_rank,
)


def test_cosine_distance_and_similarity_threshold_consistency() -> None:
    assert SIMILARITY_THRESHOLD == 0.65
    assert MAX_COSINE_DISTANCE == 0.35

    # Exact match: distance 0 -> similarity 1.0
    assert cosine_distance_to_similarity(0.0) == 1.0
    # At threshold boundary: distance 0.35 -> similarity 0.65
    assert cosine_distance_to_similarity(0.35) == 0.65
    assert similarity_to_cosine_distance(0.65) == 0.35
    # Orthogonal: distance 1.0 -> similarity 0.0
    assert cosine_distance_to_similarity(1.0) == 0.0
    # Opposite: distance 2.0 -> similarity -1.0
    assert cosine_distance_to_similarity(2.0) == -1.0
    # Above threshold distance (0.40) -> similarity 0.60 < 0.65
    assert cosine_distance_to_similarity(0.40) < SIMILARITY_THRESHOLD


def test_runbook_corpus_structure_and_synthetic_labelling() -> None:
    assert len(RUNBOOKS) == 12
    required_sections = (
        "## Symptoms",
        "## Possible Causes",
        "## Diagnostic Steps",
        "## Remediation Conditions",
        "## Remediation Steps",
        "## Validation Steps",
        "## Rollback Considerations",
        "## Escalation Conditions",
    )
    for rb in RUNBOOKS:
        assert rb["is_synthetic"] is True
        assert rb["category"]
        assert rb["environment"]
        assert "Synthetic Demo Runbook" in rb["content"]
        for section in required_sections:
            assert section in rb["content"], f"{rb['title']} missing {section}"


def test_extract_supporting_passage_picks_matching_section() -> None:
    content = (
        "## Symptoms\n- HikariCP connection timeout after 30000ms\n\n"
        "## Rollback Considerations\n- Revert DB_POOL_MAX_SIZE if max_connections saturates\n"
    )
    section, passage = extract_supporting_passage(
        content, "HikariCP connection timeout", error_type="TimeoutError"
    )
    assert section == "Symptoms"
    assert "HikariCP connection timeout" in passage


def test_build_embedding_document_includes_metadata() -> None:
    doc = build_embedding_document(
        "DB Pool", "checkout-api", "database", "production", "## Symptoms\n- Timeout"
    )
    assert "Title: DB Pool" in doc
    assert "Service: checkout-api" in doc
    assert "Category: database" in doc
    assert "Environment: production" in doc
    assert "## Symptoms" in doc


def test_metadata_boost_is_bounded() -> None:
    boost = compute_metadata_boost(
        "auth-service",
        "auth",
        "production",
        service_name="auth-service-v2.4",
        category="auth",
        environment="prod-eu-west-1",
    )
    assert 0.0 < boost <= 0.05


class _MockSession:
    def __init__(self, responses: list[list[Any]]) -> None:
        self._responses = responses
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def execute(self, stmt: Any, params: dict[str, Any]) -> list[Any]:
        self.calls.append((str(stmt), params))
        return self._responses.pop(0) if self._responses else []


@pytest.mark.asyncio
async def test_retrieve_runbooks_uses_cosine_distance_and_metadata_ranking() -> None:
    rows = [
        SimpleNamespace(
            id=1,
            title="DB Connection Pool Exhaustion Recovery",
            service_name="checkout-api",
            category="database",
            environment="production",
            is_synthetic=True,
            content="## Symptoms\n- HikariCP timeout\n## Remediation Steps\n- Terminate idle tx",
            cosine_distance=0.22,
        ),
        SimpleNamespace(
            id=11,
            title="[Synthetic] gRPC DeadlineExceeded & Worker Thread Starvation",
            service_name="checkout-api",
            category="compute",
            environment="production",
            is_synthetic=True,
            content="## Symptoms\n- DEADLINE_EXCEEDED\n## Remediation Steps\n- Scale pods",
            cosine_distance=0.21,
        ),
    ]
    session = _MockSession([rows])
    results = await retrieve_runbooks(
        session,  # type: ignore[arg-type]
        [0.1] * 768,
        "HikariCP timeout idle in transaction",
        top_k=2,
        service_name="checkout-api",
        category="database",
        environment="production",
    )

    assert len(results) == 2
    assert "embedding IS NOT NULL" in session.calls[0][0]
    assert "embedding <=> CAST(:emb AS vector)" in session.calls[0][0]
    # RB-001 gets database category boost (+0.015) over RB-011 while raw similarity stays 0.78
    assert results[0]["id"] == "RB-001"
    assert results[0]["similarity_score"] == 0.78
    assert results[0]["cosine_distance"] == 0.22
    assert results[0]["meets_threshold"] is True
    assert results[0]["section"] == "Symptoms"
    assert "HikariCP timeout" in results[0]["supporting_passage"]


@pytest.mark.asyncio
async def test_retrieve_runbooks_falls_back_when_hard_filter_empty() -> None:
    fallback_row = SimpleNamespace(
        id=3,
        title="Redis Cache Timeout Troubleshooting",
        service_name="session-service",
        category="cache",
        environment="production",
        is_synthetic=True,
        content="## Symptoms\n- redis.exceptions.TimeoutError",
        cosine_distance=0.25,
    )
    session = _MockSession([[], [fallback_row]])
    results = await retrieve_runbooks(
        session,  # type: ignore[arg-type]
        [0.2] * 768,
        "redis TimeoutError",
        top_k=2,
        service_name="inventory-worker",
        apply_hard_filters=True,
    )

    assert len(session.calls) == 2
    assert len(results) == 1
    assert results[0]["id"] == "RB-003"
    assert results[0]["similarity_score"] == 0.75


@pytest.mark.asyncio
async def test_runbook_rag_marks_no_relevant_runbooks_below_threshold() -> None:
    low_sim_results = [
        {
            "id": "RB-001",
            "title": "DB Connection Pool Exhaustion Recovery",
            "service_name": "checkout-api",
            "category": "database",
            "environment": "production",
            "is_synthetic": True,
            "content": "## Symptoms\n- HikariCP timeout",
            "section": "Symptoms",
            "supporting_passage": "- HikariCP timeout",
            "cosine_distance": 0.62,
            "similarity_score": 0.38,
            "metadata_boost": 0.0,
            "rank_score": 0.38,
            "meets_threshold": False,
        }
    ]

    class _DummySessionCtx:
        async def __aenter__(self) -> object:
            return object()

        async def __aexit__(self, *_args: object) -> None:
            return None

    with (
        patch.object(agent_graph, "_embed", new=AsyncMock(return_value=[0.1] * 768)),
        patch.object(agent_graph, "retrieve_runbooks", new=AsyncMock(return_value=low_sim_results)),
        patch("app.db.session.async_session_factory", return_value=_DummySessionCtx()),
    ):
        out = await agent_graph.runbook_rag(
            {
                "search_query": "CUDA out of memory",
                "parsed_error": {"service_name": "ml-inference-gpu", "error_type": "OutOfMemoryError"},
            }
        )

    assert out["no_relevant_runbooks"] is True
    assert len(out["retrieved_runbooks"]) == 1
    assert out["retrieved_runbooks"][0]["meets_threshold"] is False


def test_retrieval_metrics_precision_recall_and_mrr() -> None:
    assert precision_at_k(["RB-001", "RB-002"], {"RB-001"}, k=1) == 1.0
    assert precision_at_k(["RB-001", "RB-002"], {"RB-001"}, k=2) == 0.5
    assert recall_at_k(["RB-002", "RB-001"], {"RB-001"}, k=1) == 0.0
    assert recall_at_k(["RB-002", "RB-001"], {"RB-001"}, k=2) == 1.0
    assert reciprocal_rank(["RB-002", "RB-001"], {"RB-001"}) == 0.5
    assert reciprocal_rank(["RB-003", "RB-004"], {"RB-001"}) == 0.0

    cases = [
        {"id": "C1", "expected_runbook_id": "RB-001"},
        {"id": "C2", "expected_runbook_id": "RB-002"},
        {"id": "C3", "expected_runbook_id": None},
    ]
    retrieved = {
        "C1": [{"id": "RB-001"}, {"id": "RB-003"}],
        "C2": [{"id": "RB-004"}, {"id": "RB-002"}],
        "C3": [{"id": "RB-001"}],
    }
    summary = evaluate_retrieval(cases, retrieved, ks=(1, 2))
    assert summary["answerable_cases"] == 2.0
    assert summary["precision_at_1"] == 0.5
    assert summary["recall_at_2"] == 1.0
    assert summary["mrr"] == 0.75


def test_embedding_request_prep_for_primary_and_fallback_models() -> None:
    texts_001, cfg_001 = _prepare_embedding_request(
        "gemini-embedding-001", ["HikariPool timeout"], "RETRIEVAL_QUERY"
    )
    assert texts_001 == ["HikariPool timeout"]
    assert cfg_001 == {"output_dimensionality": 768, "task_type": "RETRIEVAL_QUERY"}

    texts_2, cfg_2 = _prepare_embedding_request(
        "gemini-embedding-2", ["HikariPool timeout"], "RETRIEVAL_QUERY"
    )
    assert cfg_2 == {"output_dimensionality": 768}
    assert "task_type" not in cfg_2
    assert texts_2[0].startswith("task: search result | query: ")
    assert "HikariPool timeout" in texts_2[0]
