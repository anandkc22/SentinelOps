"""Tests for LangGraph stateful workflow, HITL boundaries, retries, recovery, and idempotency."""

from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from httpx import ASGITransport, AsyncClient
from langgraph.checkpoint.memory import MemorySaver

from app.agent import graph as agent_graph
from app.api import routes
from app.db.models import AuditLog, Incident
from app.db.session import get_db
from app.main import app


def _dummy_session_ctx() -> Any:
    class _Ctx:
        async def __aenter__(self) -> object:
            return object()

        async def __aexit__(self, *_args: object) -> None:
            return None

    return _Ctx()


@pytest.mark.asyncio
async def test_state_validation_rejects_missing_inputs() -> None:
    with pytest.raises(ValueError, match="raw_logs"):
        await agent_graph.log_parser({"raw_logs": "   "})

    with pytest.raises(ValueError, match="search_query"):
        await agent_graph.runbook_rag({"search_query": ""})

    with pytest.raises(ValueError, match="raw_logs"):
        await agent_graph.root_cause_critic({"raw_logs": "", "search_query": "q"})


@pytest.mark.asyncio
async def test_retry_count_never_exceeds_max_retrieval_retries() -> None:
    parsed = agent_graph.ParsedError(
        service_name="checkout-api",
        error_type="TimeoutError",
        stack_trace_summary="Timeout in DB pool",
        search_query="initial query",
    )
    low_verdict = agent_graph.CriticVerdict(
        root_cause="Unclear cause",
        confidence=0.35,
        reasoning="Low match",
        cited_runbook_ids=[],
        refined_search_query="refined hikari query",
    )
    escalate_draft = agent_graph._LLMRemediationDraft(
        action_type=agent_graph.RemediationActionType.ESCALATE_SECOPS,
        target_service="checkout-api",
        reason="low_confidence",
        risk_level="MEDIUM",
        risk_summary="Escalate",
    )
    low_rag = [
        {
            "id": "RB-001",
            "title": "DB Pool",
            "content": "content",
            "similarity_score": 0.40,
            "meets_threshold": False,
        }
    ]

    rag_mock = AsyncMock(return_value=low_rag)
    with (
        patch.object(
            agent_graph,
            "invoke_structured_llm",
            side_effect=[parsed, low_verdict, low_verdict, escalate_draft],
        ),
        patch.object(agent_graph, "_embed", new=AsyncMock(return_value=[0.1] * 768)),
        patch.object(agent_graph, "retrieve_runbooks", new=rag_mock),
        patch("app.db.session.async_session_factory", return_value=_dummy_session_ctx()),
    ):
        graph = agent_graph.build_graph(MemorySaver())
        cfg = {"configurable": {"thread_id": "thread_retry_cap"}}
        await graph.ainvoke(
            {
                "incident_id": "11111111-1111-1111-1111-111111111111",
                "raw_logs": "ERROR unknown failure",
                "retry_count": 0,
            },
            cfg,
        )
        state = (await graph.aget_state(cfg)).values

    # Initial pass + at most 1 retry = 2 RAG calls total, retry_count capped at 1
    assert rag_mock.await_count == 2
    assert state["retry_count"] == agent_graph.MAX_RETRIEVAL_RETRIES == 1
    assert state["triggered_retry"] is False
    assert state["proposed_action"]["action_type"] == "escalate_secops"


@pytest.mark.asyncio
async def test_rejection_and_invalid_decision_never_reach_execute_remediation() -> None:
    saver = MemorySaver()
    parsed = agent_graph.ParsedError(
        service_name="checkout-api",
        error_type="TimeoutError",
        stack_trace_summary="HikariPool timeout",
        search_query="HikariPool timeout",
    )
    verdict = agent_graph.CriticVerdict(
        root_cause="Pool exhausted",
        confidence=0.92,
        reasoning="Matches RB-001",
        cited_runbook_ids=["RB-001"],
    )
    draft = agent_graph._LLMRemediationDraft(
        action_type=agent_graph.RemediationActionType.TERMINATE_IDLE_TX,
        target_service="checkout-api",
        idle_seconds=120,
        risk_level="LOW",
        risk_summary="Terminate idle tx",
    )
    good_rag = [
        {
            "id": "RB-001",
            "title": "DB Pool",
            "content": "Terminate idle tx",
            "similarity_score": 0.91,
            "meets_threshold": True,
        }
    ]

    exec_spy = AsyncMock(side_effect=agent_graph.execute_remediation)
    with (
        patch.object(agent_graph, "execute_remediation", new=exec_spy),
        patch.object(
            agent_graph,
            "invoke_structured_llm",
            side_effect=[parsed, verdict, draft, parsed, verdict, draft],
        ),
        patch.object(agent_graph, "_embed", new=AsyncMock(return_value=[0.1] * 768)),
        patch.object(agent_graph, "retrieve_runbooks", new=AsyncMock(return_value=good_rag)),
        patch("app.db.session.async_session_factory", return_value=_dummy_session_ctx()),
    ):
        graph = agent_graph.build_graph(saver)

        # Rejection path
        cfg_rej = {"configurable": {"thread_id": "thread_reject_test"}}
        await graph.ainvoke(
            {
                "incident_id": "22222222-2222-2222-2222-222222222222",
                "raw_logs": "ERROR HikariPool",
                "retry_count": 0,
            },
            cfg_rej,
        )
        await graph.aupdate_state(
            cfg_rej,
            {"human_decision": "reject", "human_feedback": "DBA will handle"},
            as_node="propose_remediation",
        )
        chunks_rej = [c async for c in graph.astream(None, cfg_rej, stream_mode="updates")]
        assert not any("execute_remediation" in c for c in chunks_rej)
        exec_spy.assert_not_awaited()

        # Invalid/missing decision path
        cfg_inv = {"configurable": {"thread_id": "thread_invalid_test"}}
        await graph.ainvoke(
            {
                "incident_id": "33333333-3333-3333-3333-333333333333",
                "raw_logs": "ERROR HikariPool",
                "retry_count": 0,
            },
            cfg_inv,
        )
        await graph.aupdate_state(
            cfg_inv,
            {"human_decision": "invalid_action", "human_feedback": ""},
            as_node="propose_remediation",
        )
        chunks_inv = [c async for c in graph.astream(None, cfg_inv, stream_mode="updates")]
        assert not any("execute_remediation" in c for c in chunks_inv)
        exec_spy.assert_not_awaited()


@pytest.mark.asyncio
async def test_checkpoint_recovery_across_graph_reinstantiation_and_receipt_idempotency() -> None:
    saver = MemorySaver()
    parsed = agent_graph.ParsedError(
        service_name="checkout-api",
        error_type="TimeoutError",
        stack_trace_summary="HikariPool timeout",
        search_query="HikariPool timeout",
    )
    verdict = agent_graph.CriticVerdict(
        root_cause="Pool exhausted",
        confidence=0.92,
        reasoning="Matches RB-001",
        cited_runbook_ids=["RB-001"],
    )
    draft = agent_graph._LLMRemediationDraft(
        action_type=agent_graph.RemediationActionType.TERMINATE_IDLE_TX,
        target_service="checkout-api",
        idle_seconds=120,
        risk_level="LOW",
        risk_summary="Terminate idle tx",
    )
    good_rag = [
        {
            "id": "RB-001",
            "title": "DB Pool",
            "content": "Terminate idle tx",
            "similarity_score": 0.91,
            "meets_threshold": True,
        }
    ]

    with (
        patch.object(
            agent_graph,
            "invoke_structured_llm",
            side_effect=[parsed, verdict, draft],
        ),
        patch.object(agent_graph, "_embed", new=AsyncMock(return_value=[0.1] * 768)),
        patch.object(agent_graph, "retrieve_runbooks", new=AsyncMock(return_value=good_rag)),
        patch("app.db.session.async_session_factory", return_value=_dummy_session_ctx()),
    ):
        graph_before_restart = agent_graph.build_graph(saver)
        cfg = {"configurable": {"thread_id": "thread_restart_recovery"}}
        await graph_before_restart.ainvoke(
            {
                "incident_id": "44444444-4444-4444-4444-444444444444",
                "raw_logs": "ERROR HikariPool",
                "retry_count": 0,
            },
            cfg,
        )

    # Simulate backend restart: brand-new compiled graph attached to the same checkpointer
    graph_after_restart = agent_graph.build_graph(saver)
    saved = await graph_after_restart.aget_state(cfg)
    assert saved.values["proposed_action"]["action_type"] == "terminate_idle_tx"

    await graph_after_restart.aupdate_state(
        cfg,
        {"human_decision": "approve", "human_feedback": "approved after restart"},
        as_node="propose_remediation",
    )
    chunks = [c async for c in graph_after_restart.astream(None, cfg, stream_mode="updates")]
    assert len(chunks) == 1
    assert "execute_remediation" in chunks[0]
    receipt = chunks[0]["execute_remediation"]["remediation_result"]
    assert receipt["status"] == "executed"
    assert receipt["receipt_id"].startswith("rcpt_")

    # Direct idempotency check on execute_remediation
    final_state = (await graph_after_restart.aget_state(cfg)).values
    second_call = await agent_graph.execute_remediation(final_state)
    assert second_call["remediation_result"] == receipt


@pytest.mark.asyncio
async def test_api_decision_idempotency_and_conflict_guards() -> None:
    inc_id = uuid.uuid4()
    inc = Incident(
        id=inc_id,
        thread_id="thread_idem_1",
        preset_id="db_pool",
        service_name="checkout-api",
        severity="SEV1",
        raw_logs="HikariPool timeout",
        status="AWAITING_APPROVAL",
        root_cause={"root_cause": "Pool exhausted", "confidence": 0.92},
        proposed_action={
            "action_type": "terminate_idle_tx",
            "target_service": "checkout-api",
            "parameters": {"idle_seconds": 120},
            "preview_command": "SELECT pg_terminate_backend(pid);",
            "risk_level": "LOW",
            "risk_summary": "Terminate idle tx",
        },
        created_at=datetime.now(UTC),
    )
    audit_logs: list[AuditLog] = []

    class _Session:
        async def get(self, _model: Any, pk: uuid.UUID) -> Incident | None:
            return inc if pk == inc_id else None

        async def execute(self, _stmt: Any) -> Any:
            return SimpleNamespace(scalars=lambda: list(reversed(audit_logs)))

        async def commit(self) -> None:
            return None

    class _SpyGraph:
        def __init__(self) -> None:
            self.astream_calls = 0

        async def aget_state(self, _cfg: Any) -> SimpleNamespace:
            return SimpleNamespace(
                values={
                    "root_cause_analysis": inc.root_cause,
                    "proposed_action": inc.proposed_action,
                }
            )

        async def aupdate_state(self, *_args: Any, **_kwargs: Any) -> None:
            return None

        async def astream(self, *_args: Any, **_kwargs: Any) -> AsyncGenerator[dict[str, Any], None]:
            self.astream_calls += 1
            yield {
                "execute_remediation": {
                    "remediation_result": {
                        "status": "executed",
                        "receipt_id": "rcpt_abc123",
                        "ticket_id": "INC-IDEM",
                        "summary": "Executed once",
                    }
                }
            }

    fake_db = _Session()
    spy_graph = _SpyGraph()

    async def _override_get_db() -> AsyncGenerator[_Session, None]:
        yield fake_db

    async def _save_audit(_inc_id: str, node: str, payload: dict[str, Any], latency: int) -> None:
        audit_logs.append(
            AuditLog(
                id=len(audit_logs) + 1,
                incident_id=inc_id,
                node_name=node,
                payload=payload,
                latency_ms=latency,
                created_at=datetime.now(UTC),
            )
        )

    app.dependency_overrides[get_db] = _override_get_db
    app.state.graph = spy_graph
    try:
        with (
            patch.object(routes, "_emit", new=AsyncMock()),
            patch.object(routes, "_save_audit", side_effect=_save_audit),
        ):
            transport = ASGITransport(app=app)
            async with AsyncClient(transport=transport, base_url="http://test") as client:
                # 1. Wrong thread_id -> 400
                bad_thread = await client.post(
                    f"/api/incidents/{inc_id}/decision",
                    json={"thread_id": "wrong_thread", "action": "approve"},
                )
                assert bad_thread.status_code == 400

                # 2. First approval -> executes once
                first = await client.post(
                    f"/api/incidents/{inc_id}/decision",
                    json={"thread_id": "thread_idem_1", "action": "approve"},
                )
                assert first.status_code == 200
                assert first.json()["status"] == "RESOLVED"
                assert spy_graph.astream_calls == 1

                # 3. Repeated approval -> idempotent replay, no second execution
                second = await client.post(
                    f"/api/incidents/{inc_id}/decision",
                    json={"thread_id": "thread_idem_1", "action": "approve"},
                )
                assert second.status_code == 200
                assert second.json()["status"] == "RESOLVED"
                assert second.json()["remediation_result"]["receipt_id"] == "rcpt_abc123"
                assert second.json()["remediation_result"]["idempotent_replay"] is True
                assert spy_graph.astream_calls == 1

                # 4. Conflicting reject after RESOLVED -> 409
                conflict = await client.post(
                    f"/api/incidents/{inc_id}/decision",
                    json={"thread_id": "thread_idem_1", "action": "reject"},
                )
                assert conflict.status_code == 409
    finally:
        app.dependency_overrides.clear()
