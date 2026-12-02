"""WebSocket replay/validation tests and structured error/readiness endpoint tests."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any, Self
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from httpx import ASGITransport, AsyncClient
from sqlalchemy.exc import OperationalError
from starlette.websockets import WebSocketDisconnect

from app.api import ws as ws_module
from app.db.models import AuditLog, Incident
from app.main import app


def test_websocket_rejects_invalid_uuid() -> None:
    client = TestClient(app)
    with (
        pytest.raises(WebSocketDisconnect) as exc_info,
        client.websocket_connect("/ws/incidents/not-a-valid-uuid"),
    ):
        pass
    assert exc_info.value.code == 1008


def test_websocket_replays_ordered_audit_logs_and_waiting_approval() -> None:
    inc_id = uuid.uuid4()
    inc = Incident(
        id=inc_id,
        thread_id="thread_ws_replay",
        preset_id="db_pool",
        service_name="checkout-api",
        severity="SEV1",
        raw_logs="HikariPool timeout",
        status="AWAITING_APPROVAL",
        root_cause={
            "root_cause": "DB pool exhausted",
            "reasoning": "Matches RB-001",
            "confidence": 0.91,
            "citation_verified": True,
            "cited_runbook_ids": ["RB-001"],
        },
        proposed_action={
            "action_type": "terminate_idle_tx",
            "target_service": "checkout-api",
            "parameters": {"idle_seconds": 120},
            "preview_command": "SELECT pg_terminate_backend(pid);",
            "risk_level": "LOW",
            "risk_summary": "Terminate idle transactions",
        },
        created_at=datetime.now(UTC),
    )
    logs = [
        AuditLog(
            id=1,
            incident_id=inc_id,
            node_name="log_parser",
            payload={"parsed_error": {"service_name": "checkout-api"}},
            latency_ms=120,
            created_at=datetime(2026, 12, 1, 10, 0, 1, tzinfo=UTC),
        ),
        AuditLog(
            id=2,
            incident_id=inc_id,
            node_name="runbook_rag",
            payload={"retrieved_runbooks": [{"id": "RB-001"}]},
            latency_ms=80,
            created_at=datetime(2026, 12, 1, 10, 0, 2, tzinfo=UTC),
        ),
    ]

    class _FakeWsSession:
        async def __aenter__(self) -> Self:
            return self

        async def __aexit__(self, *_args: object) -> None:
            return None

        async def execute(self, _stmt: Any) -> SimpleNamespace:
            return SimpleNamespace(scalars=lambda: logs)

        async def get(self, _model: Any, pk: uuid.UUID) -> Incident | None:
            return inc if pk == inc_id else None

    client = TestClient(app)
    with (
        patch.object(ws_module, "async_session_factory", return_value=_FakeWsSession()),
        client.websocket_connect(f"/ws/incidents/{inc_id}") as ws,
    ):
        frame1 = ws.receive_json()
        frame2 = ws.receive_json()
        frame3 = ws.receive_json()

    assert frame1["node"] == "log_parser"
    assert frame1["status"] == "completed"
    assert frame2["node"] == "runbook_rag"
    assert frame2["status"] == "completed"
    assert frame3["node"] == "execute_remediation"
    assert frame3["status"] == "waiting_approval"
    assert frame3["payload"]["cited_runbook_ids"] == ["RB-001"]
    assert frame3["payload"]["target_service"] == "checkout-api"


@pytest.mark.asyncio
async def test_health_ready_returns_503_when_database_unavailable() -> None:
    class _BrokenSession:
        async def __aenter__(self) -> Self:
            return self

        async def __aexit__(self, *_args: object) -> None:
            return None

        async def execute(self, _stmt: Any) -> None:
            raise OperationalError("SELECT 1", {}, Exception("connection refused"))

    with patch("app.db.session.async_session_factory", return_value=_BrokenSession()):
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            res = await client.get("/health/ready")

    assert res.status_code == 503
    assert res.json() == {"status": "degraded", "database": "unavailable"}


@pytest.mark.asyncio
async def test_structured_http_error_response_shape() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        res = await client.get("/api/incidents/not-a-uuid")

    assert res.status_code == 400
    body = res.json()
    assert body["detail"] == "Invalid incident_id format."
    assert body["error"]["code"] == "http_400"
    assert body["error"]["message"] == "Invalid incident_id format."
