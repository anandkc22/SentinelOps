"""Async FastAPI endpoint tests with mocked database and LangGraph state."""

from __future__ import annotations

import uuid
from collections.abc import AsyncGenerator
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from httpx import ASGITransport, AsyncClient

from app.agent.graph import strip_irrelevant_runbook_mentions
from app.api import routes
from app.db.models import AuditLog, Incident, Runbook
from app.db.session import get_db
from app.main import app


class _FakeResult:
    def __init__(self, items: list[Any]) -> None:
        self._items = items

    def scalars(self) -> list[Any]:
        return self._items


class _FakeAsyncSession:
    """Minimal in-memory AsyncSession stand-in for API unit tests."""

    def __init__(
        self,
        incidents: list[Incident] | None = None,
        runbooks: list[Runbook] | None = None,
        audit_logs: list[AuditLog] | None = None,
    ) -> None:
        self.incidents = incidents or []
        self.runbooks = runbooks or []
        self.audit_logs = audit_logs or []
        self.added: list[Any] = []

    def add(self, obj: Any) -> None:
        self.added.append(obj)
        if isinstance(obj, Incident):
            self.incidents.append(obj)
        elif isinstance(obj, AuditLog):
            self.audit_logs.append(obj)

    async def commit(self) -> None:
        return None

    async def execute(self, stmt: Any) -> _FakeResult:
        sql_str = str(stmt).lower()
        if "runbooks" in sql_str:
            return _FakeResult(self.runbooks)
        if "audit_logs" in sql_str:
            return _FakeResult(self.audit_logs)
        return _FakeResult(self.incidents)

    async def get(self, _model: Any, pk: uuid.UUID) -> Incident | None:
        for inc in self.incidents:
            if inc.id == pk:
                return inc
        return None


class _FakeGraph:
    """Mock compiled LangGraph exposing aupdate_state, astream, and aget_state."""

    def __init__(self, decision_action: str = "approve") -> None:
        self.decision_action = decision_action
        self.updated_states: list[dict[str, Any]] = []

    async def aupdate_state(
        self, _config: dict[str, Any], values: dict[str, Any], **_kwargs: Any
    ) -> None:
        self.updated_states.append(values)
        if "human_decision" in values:
            self.decision_action = values["human_decision"]

    async def astream(
        self, _inp: Any, _config: dict[str, Any], **_kwargs: Any
    ) -> AsyncGenerator[dict[str, Any], None]:
        if self.decision_action == "approve":
            result = {
                "status": "executed",
                "executed_command": "kubectl scale deploy/checkout-api --replicas=4",
                "ticket_id": "INC-TEST1234",
                "summary": "Remediation executed successfully and incident marked resolved.",
            }
        else:
            result = {
                "status": "escalated",
                "ticket_id": "INC-TEST1234",
                "summary": "Rejected by operator — incident escalated to senior on-call.",
                "feedback": "Needs DBA review",
            }
        yield {"execute_remediation": {"remediation_result": result}}

    async def aget_state(self, _config: dict[str, Any]) -> SimpleNamespace:
        return SimpleNamespace(
            values={
                "root_cause_analysis": {"root_cause": "Pool exhausted", "confidence": 0.92},
                "proposed_action": {
                    "description": "Increase DB pool size",
                    "command": "kubectl scale deploy/checkout-api --replicas=4",
                },
            }
        )


@pytest.fixture
def sample_incident() -> Incident:
    return Incident(
        id=uuid.uuid4(),
        thread_id="thread_test1234",
        preset_id="db_pool",
        service_name="checkout-api",
        severity="SEV1",
        raw_logs="HikariPool-1 - Connection is not available",
        status="AWAITING_APPROVAL",
        root_cause={"root_cause": "DB pool exhausted", "confidence": 0.92},
        proposed_action={"description": "Increase pool size", "command": "DB_POOL_MAX_SIZE=50"},
        created_at=datetime.now(UTC),
    )


@pytest.mark.asyncio
async def test_health_returns_ok() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


@pytest.mark.asyncio
async def test_list_incidents_returns_valid_list(sample_incident: Incident) -> None:
    fake_db = _FakeAsyncSession([sample_incident])

    async def _override_get_db() -> AsyncGenerator[_FakeAsyncSession, None]:
        yield fake_db

    app.dependency_overrides[get_db] = _override_get_db
    try:
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            response = await client.get("/api/incidents")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    data = response.json()
    assert isinstance(data, list)
    assert len(data) == 1
    assert data[0]["service_name"] == "checkout-api"
    assert data[0]["status"] == "AWAITING_APPROVAL"
    assert "raw_stack_trace" in data[0]


@pytest.mark.asyncio
async def test_list_runbooks_excludes_embedding() -> None:
    rb = Runbook(
        id=1,
        title="DB Connection Pool Exhaustion Recovery",
        service_name="checkout-api",
        category="database",
        environment="production",
        is_synthetic=True,
        content="## Symptoms\n- Pool exhausted",
        embedding=[0.1] * 768,
    )
    fake_db = _FakeAsyncSession(runbooks=[rb])

    async def _override_get_db() -> AsyncGenerator[_FakeAsyncSession, None]:
        yield fake_db

    app.dependency_overrides[get_db] = _override_get_db
    try:
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            response = await client.get("/api/runbooks")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    data = response.json()
    assert data == [
        {
            "id": 1,
            "title": "DB Connection Pool Exhaustion Recovery",
            "service_name": "checkout-api",
            "category": "database",
            "environment": "production",
            "is_synthetic": True,
            "content": "## Symptoms\n- Pool exhausted",
        }
    ]
    assert "embedding" not in data[0]


@pytest.mark.asyncio
async def test_trigger_preset_and_custom_logs() -> None:
    fake_db = _FakeAsyncSession()

    async def _override_get_db() -> AsyncGenerator[_FakeAsyncSession, None]:
        yield fake_db

    app.dependency_overrides[get_db] = _override_get_db
    app.state.graph = _FakeGraph()

    async def _noop_investigation(*_args: Any, **_kwargs: Any) -> None:
        return None

    try:
        with patch.object(routes, "_run_investigation", side_effect=_noop_investigation):
            transport = ASGITransport(app=app)
            async with AsyncClient(transport=transport, base_url="http://test") as client:
                preset_res = await client.post(
                    "/api/incidents/trigger",
                    json={"preset_id": "db_pool"},
                )
                custom_res = await client.post(
                    "/api/incidents/trigger",
                    json={
                        "custom_logs": "ERROR: connection refused",
                        "service_name": "billing-api",
                    },
                )
    finally:
        app.dependency_overrides.clear()

    assert preset_res.status_code == 200
    preset_body = preset_res.json()
    assert preset_body["status"] == "investigating"
    assert preset_body["incident_id"]
    assert preset_body["thread_id"].startswith("thread_")

    assert custom_res.status_code == 200
    custom_body = custom_res.json()
    assert custom_body["status"] == "investigating"
    assert custom_body["incident_id"]
    assert custom_body["thread_id"].startswith("thread_")
    assert fake_db.incidents[-1].service_name == "billing-api"
    assert fake_db.incidents[-1].preset_id == "custom"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("action", "expected_status", "expected_result_status"),
    [
        ("approve", "RESOLVED", "executed"),
        ("reject", "ESCALATED", "escalated"),
    ],
)
async def test_decision_approve_and_reject(
    sample_incident: Incident,
    action: str,
    expected_status: str,
    expected_result_status: str,
) -> None:
    fake_db = _FakeAsyncSession([sample_incident])

    async def _override_get_db() -> AsyncGenerator[_FakeAsyncSession, None]:
        yield fake_db

    app.dependency_overrides[get_db] = _override_get_db
    app.state.graph = _FakeGraph()

    try:
        with (
            patch.object(routes, "_emit", new=AsyncMock()),
            patch.object(routes, "_save_audit", new=AsyncMock()),
        ):
            transport = ASGITransport(app=app)
            async with AsyncClient(transport=transport, base_url="http://test") as client:
                res = await client.post(
                    f"/api/incidents/{sample_incident.id}/decision",
                    json={
                        "thread_id": sample_incident.thread_id,
                        "action": action,
                        "feedback": "Needs DBA review" if action == "reject" else None,
                    },
                )
    finally:
        app.dependency_overrides.clear()

    assert res.status_code == 200
    body = res.json()
    assert body["status"] == expected_status
    assert body["remediation_result"]["status"] == expected_result_status


@pytest.mark.asyncio
async def test_get_incident_detail_hydrates_audit_logs_and_metadata() -> None:
    inc_id = uuid.UUID("d48c1234-5678-4abc-9def-1234567890ab")
    inc = Incident(
        id=inc_id,
        thread_id="thread_d48c1234",
        preset_id="redis_timeout",
        title="Redis Cache Timeout",
        service_name="session-service",
        severity="SEV2",
        raw_logs="redis.exceptions.TimeoutError: Timeout reading from socket",
        status="RESOLVED",
        root_cause={
            "root_cause": "Redis memory pressure caused eviction stalls.",
            "reasoning": (
                "Runbook RB-002 (Auth Service) is irrelevant to this issue. "
                "RB-003 confirms maxmemory=512mb with noeviction causes socket timeouts."
            ),
            "confidence": 0.94,
            "citation_verified": True,
        },
        proposed_action={
            "action_type": "update_env_var",
            "target_service": "session-service",
            "parameters": {"env_key": "REDIS_MAXMEMORY_POLICY", "env_value": "allkeys-lru"},
            "preview_command": "kubectl set env deployment/session-service REDIS_MAXMEMORY_POLICY=allkeys-lru",
            "risk_level": "LOW",
            "risk_summary": "Switch Redis eviction policy to allkeys-lru.",
        },
        created_at=datetime(2026, 12, 1, 10, 0, 0, tzinfo=UTC),
    )
    logs = [
        AuditLog(
            id=1,
            incident_id=inc_id,
            node_name="log_parser",
            payload={"parsed_error": {"error_type": "TimeoutError"}},
            latency_ms=310,
            created_at=datetime(2026, 12, 1, 10, 0, 1, tzinfo=UTC),
        ),
        AuditLog(
            id=2,
            incident_id=inc_id,
            node_name="execute_remediation",
            payload={
                "remediation_result": {
                    "status": "executed",
                    "ticket_id": "INC-D48C",
                    "executed_command": "kubectl set env deployment/session-service REDIS_MAXMEMORY_POLICY=allkeys-lru",
                }
            },
            latency_ms=145,
            created_at=datetime(2026, 12, 1, 10, 0, 4, tzinfo=UTC),
        ),
    ]
    fake_db = _FakeAsyncSession([inc], audit_logs=logs)

    async def _override_get_db() -> AsyncGenerator[_FakeAsyncSession, None]:
        yield fake_db

    app.dependency_overrides[get_db] = _override_get_db
    try:
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            res = await client.get(f"/api/incidents/{inc_id}")
            not_found = await client.get(f"/api/incidents/{uuid.uuid4()}")
            bad_id = await client.get("/api/incidents/not-a-uuid")
    finally:
        app.dependency_overrides.clear()

    assert res.status_code == 200
    body = res.json()
    assert body["short_id"] == "INC-D48C"
    assert body["title"] == "Redis Cache Timeout"
    assert body["action_type"] == "update_env_var"
    assert (
        body["preview_command"]
        == "kubectl set env deployment/session-service REDIS_MAXMEMORY_POLICY=allkeys-lru"
    )
    assert "irrelevant" not in body["summary"].lower()
    assert "RB-003" in body["summary"]
    assert len(body["audit_logs"]) == 2
    assert [a["node_name"] for a in body["audit_logs"]] == [
        "log_parser",
        "execute_remediation",
    ]
    assert body["audit_logs"][0]["status"] == "completed"
    assert body["audit_logs"][0]["latency_ms"] == 310
    assert not_found.status_code == 404
    assert bad_id.status_code == 400


def test_strip_irrelevant_runbook_mentions() -> None:
    raw = (
        "While RB-001 (DB Pool) is irrelevant to this failure, RB-003 explains the Redis stall. "
        "Runbook RB-005 was discarded as not applicable."
    )
    cleaned = strip_irrelevant_runbook_mentions(raw)
    assert "RB-001" not in cleaned
    assert "RB-005" not in cleaned
    assert "RB-003 explains the Redis stall." in cleaned
