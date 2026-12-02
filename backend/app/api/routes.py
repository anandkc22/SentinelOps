"""REST API routes for incident management."""

from __future__ import annotations

import asyncio
import re
import time
import uuid
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.graph import strip_irrelevant_runbook_mentions
from app.api.ws import manager
from app.db.models import AuditLog, Incident, Runbook
from app.db.seed import MOCK_INCIDENTS
from app.db.session import async_session_factory, get_db
from app.schemas.incident import (
    DecisionRequest,
    DecisionResponse,
    RunbookRead,
    TriggerRequest,
    TriggerResponse,
)

router = APIRouter(prefix="/api", tags=["incidents"])


# ═══════════════════════════════════════════════════════════════════════════
# Utilities
# ═══════════════════════════════════════════════════════════════════════════
_NEXT_NODE: dict[str, str] = {
    "runbook_rag": "root_cause_critic",
}


def _predict_next(node_name: str, output: dict[str, Any]) -> str | None:
    """Best-effort prediction of the next node for 'running' events."""
    if node_name == "log_parser":
        if output.get("injection_detected"):
            return "propose_remediation"
        return "runbook_rag"
    if node_name in _NEXT_NODE:
        return _NEXT_NODE[node_name]
    if node_name == "root_cause_critic":
        if output.get("confidence", 1.0) < 0.7 and output.get("retry_count", 0) < 2:
            return "runbook_rag"
        return "propose_remediation"
    return None


def _safe(data: Any) -> Any:
    """Coerce a value tree to JSON-safe types."""
    if data is None or isinstance(data, (str, int, float, bool)):
        return data
    if isinstance(data, dict):
        return {str(k): _safe(v) for k, v in data.items()}
    if isinstance(data, (list, tuple)):
        return [_safe(v) for v in data]
    return str(data)


async def _emit(
    incident_id: str,
    node: str,
    status: str,
    payload: dict[str, Any] | None = None,
    latency_ms: int = 0,
) -> None:
    """Push a node event to all WebSocket subscribers."""
    await manager.broadcast(incident_id, {
        "node": node,
        "status": status,
        "payload": _safe(payload or {}),
        "latency_ms": latency_ms,
        "timestamp": datetime.now(UTC).isoformat(),
    })


async def _save_audit(
    incident_id: str, node: str, payload: dict[str, Any], latency_ms: int
) -> None:
    """Persist a completed-node record to audit_logs."""
    async with async_session_factory() as session:
        session.add(AuditLog(
            incident_id=uuid.UUID(incident_id),
            node_name=node,
            payload=_safe(payload),
            latency_ms=latency_ms,
        ))
        await session.commit()


# ═══════════════════════════════════════════════════════════════════════════
# Background task: LangGraph investigation
# ═══════════════════════════════════════════════════════════════════════════
async def _run_investigation(
    incident_id: str,
    thread_id: str,
    raw_logs: str,
    graph: Any,
) -> None:
    """Stream the investigation graph, broadcasting events over WebSocket."""
    from app.agent.graph import IncidentState

    config: dict[str, Any] = {"configurable": {"thread_id": thread_id}}
    initial_state: IncidentState = {
        "incident_id": incident_id,
        "raw_logs": raw_logs,
        "retry_count": 0,
        "human_decision": "",
        "human_feedback": "",
    }

    # Signal the first node is starting
    await _emit(incident_id, "log_parser", "running")
    tick = time.monotonic()

    try:
        async for chunk in graph.astream(
            initial_state, config, stream_mode="updates"
        ):
            now = time.monotonic()
            latency_ms = int((now - tick) * 1000)
            tick = now

            for node_name, node_output in chunk.items():
                if node_name.startswith("__"):
                    continue

                await _emit(
                    incident_id, node_name, "completed", node_output, latency_ms
                )
                await _save_audit(incident_id, node_name, node_output, latency_ms)

                # Predict and announce the next node
                nxt = _predict_next(node_name, node_output)
                if nxt:
                    await _emit(incident_id, nxt, "running")

        # ── Check whether graph paused at the HITL interrupt ───────────
        state = await graph.aget_state(config)
        if state.next:  # pending nodes → paused at interrupt
            rca = state.values.get("root_cause_analysis") or {}
            action = state.values.get("proposed_action") or {}
            parsed = state.values.get("parsed_error") or {}
            runbooks = state.values.get("retrieved_runbooks") or []
            waiting_payload = {
                "headline": strip_irrelevant_runbook_mentions(
                    str(rca.get("root_cause") or "Root cause identified")
                ),
                "summary": strip_irrelevant_runbook_mentions(
                    str(rca.get("reasoning") or rca.get("root_cause") or "")
                ),
                "affected_module": parsed.get("service_name", ""),
                "exception_type": parsed.get("error_type", "ProductionException"),
                "confidence_score": rca.get("confidence", 0.85),
                "citation_verified": rca.get("citation_verified", True),
                "injection_detected": bool(state.values.get("injection_detected", False)),
                "retrieved_runbooks": runbooks,
                "action_type": action.get("action_type", ""),
                "target_service": action.get("target_service", ""),
                "parameters": action.get("parameters", {}),
                "proposed_action": action.get("risk_summary") or action.get("description", ""),
                "proposed_command": action.get("preview_command") or action.get("command", ""),
                "risk_assessment": (
                    f"{str(action.get('risk_level', 'MEDIUM')).removeprefix('Risk:').strip()} — "
                    f"{action.get('risk_summary') or action.get('estimated_impact', '')}"
                ).strip(" —"),
                "checkpoint_id": thread_id,
            }
            await _emit(
                incident_id,
                "execute_remediation",
                "waiting_approval",
                waiting_payload,
            )
            async with async_session_factory() as session:
                inc = await session.get(Incident, uuid.UUID(incident_id))
                if inc:
                    inc.status = "AWAITING_APPROVAL"
                    inc.root_cause = rca
                    inc.proposed_action = action
                    if inc.preset_id == "custom" and parsed.get("error_type"):
                        svc = str(parsed.get("service_name") or inc.service_name).strip()
                        inc.title = f"{svc}: {parsed['error_type']}"
                    await session.commit()

    except Exception as exc:  # noqa: BLE001
        await _emit(incident_id, "system", "failed", {"error": str(exc)})
        async with async_session_factory() as session:
            inc = await session.get(Incident, uuid.UUID(incident_id))
            if inc:
                inc.status = "FAILED"
                await session.commit()


# ═══════════════════════════════════════════════════════════════════════════
# Incident serialization helpers
# ═══════════════════════════════════════════════════════════════════════════
_EXCEPTION_TITLE_RE = re.compile(
    r"\b([A-Z][A-Za-z0-9]*(?:Error|Exception|Timeout|Failure|Exhaustion))\b"
)


def _short_incident_id(incident_id: uuid.UUID | str) -> str:
    return f"INC-{str(incident_id).replace('-', '')[:4].upper()}"


def _derive_incident_title(inc: Incident) -> str:
    stored = getattr(inc, "title", None)
    if isinstance(stored, str) and stored.strip():
        return stored.strip()
    preset = MOCK_INCIDENTS.get(inc.preset_id)
    if preset and preset.get("title"):
        return str(preset["title"])
    rca = inc.root_cause if isinstance(inc.root_cause, dict) else {}
    rc_text = rca.get("root_cause")
    if isinstance(rc_text, str) and rc_text.strip():
        first_sentence = re.split(r"(?<=[.!?])\s+", rc_text.strip())[0]
        return first_sentence[:80] + ("..." if len(first_sentence) > 80 else "")
    return f"{inc.service_name} Triage"


def _derive_custom_title(service_name: str, raw_logs: str) -> str:
    match = _EXCEPTION_TITLE_RE.search(raw_logs)
    if match:
        return f"{service_name}: {match.group(1)}"
    return f"{service_name} Triage"


def _serialize_audit_log(
    log: AuditLog, incident_status: str | None = None
) -> dict[str, Any]:
    payload = log.payload if isinstance(log.payload, dict) else {}
    status = "completed"
    if log.node_name == "execute_remediation":
        rem = (
            payload.get("remediation_result")
            if isinstance(payload.get("remediation_result"), dict)
            else payload
        )
        rem_status = str(rem.get("status", "")).lower()
        if rem_status in ("rejected", "escalated") or incident_status in (
            "REJECTED",
            "ESCALATED",
        ):
            status = "rejected"
    return {
        "id": log.id,
        "incident_id": str(log.incident_id),
        "node_name": log.node_name,
        "payload": _safe(payload),
        "latency_ms": log.latency_ms,
        "status": status,
        "created_at": log.created_at.isoformat(),
    }


def _serialize_incident(
    i: Incident, audit_logs: list[AuditLog] | None = None
) -> dict[str, Any]:
    rca = i.root_cause if isinstance(i.root_cause, dict) else {}
    act = i.proposed_action if isinstance(i.proposed_action, dict) else {}

    raw_rc = rca.get("root_cause") if rca else i.root_cause
    root_cause = (
        strip_irrelevant_runbook_mentions(raw_rc)
        if isinstance(raw_rc, str)
        else raw_rc
    )
    raw_summary = rca.get("reasoning") if rca else None
    summary = (
        strip_irrelevant_runbook_mentions(raw_summary)
        if isinstance(raw_summary, str)
        else raw_summary
    )

    action_type = act.get("action_type") if act else None
    preview_command = (act.get("preview_command") or act.get("command")) if act else None
    short_id = _short_incident_id(i.id)

    payload: dict[str, Any] = {
        "id": str(i.id),
        "short_id": short_id,
        "ticket_id": short_id,
        "thread_id": i.thread_id,
        "preset_id": i.preset_id,
        "title": _derive_incident_title(i),
        "service_name": i.service_name,
        "severity": i.severity,
        "raw_log": i.raw_logs,
        "raw_stack_trace": i.raw_logs,
        "status": i.status,
        "root_cause": root_cause,
        "summary": summary,
        "confidence_score": rca.get("confidence") if rca else None,
        "citation_verified": rca.get("citation_verified") if rca else None,
        "action_type": action_type,
        "preview_command": preview_command,
        "proposed_action": (act.get("risk_summary") or act.get("description"))
        if act
        else i.proposed_action,
        "proposed_command": preview_command,
        "created_at": i.created_at.isoformat(),
    }

    if audit_logs is not None:
        serialized_logs = [_serialize_audit_log(log, i.status) for log in audit_logs]
        payload["audit_logs"] = serialized_logs

        exec_log = next(
            (
                log
                for log in reversed(serialized_logs)
                if log["node_name"] == "execute_remediation"
            ),
            None,
        )
        if exec_log:
            exec_payload = exec_log["payload"]
            rem = (
                exec_payload.get("remediation_result")
                if isinstance(exec_payload.get("remediation_result"), dict)
                else exec_payload
            )
            payload["remediation_result"] = rem
        elif i.status in ("RESOLVED", "REJECTED", "ESCALATED") and act:
            payload["remediation_result"] = {
                "status": "executed" if i.status == "RESOLVED" else "escalated",
                "action": act,
                "executed_command": preview_command,
                "ticket_id": short_id,
            }

    return payload


# ═══════════════════════════════════════════════════════════════════════════
# GET /api/incidents
# ═══════════════════════════════════════════════════════════════════════════
@router.get("/incidents")
async def list_incidents(db: Annotated[AsyncSession, Depends(get_db)]) -> list[dict[str, Any]]:
    result = await db.execute(
        select(Incident).order_by(Incident.created_at.desc()).limit(50)
    )
    return [_serialize_incident(i) for i in result.scalars()]


# ═══════════════════════════════════════════════════════════════════════════
# GET /api/incidents/{incident_id}
# ═══════════════════════════════════════════════════════════════════════════
@router.get("/incidents/{incident_id}")
async def get_incident_detail(
    incident_id: str, db: Annotated[AsyncSession, Depends(get_db)]
) -> dict[str, Any]:
    try:
        parsed_id = uuid.UUID(incident_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=400, detail="Invalid incident_id format."
        ) from exc

    inc = await db.get(Incident, parsed_id)
    if not inc:
        raise HTTPException(status_code=404, detail="Incident not found.")

    logs_result = await db.execute(
        select(AuditLog)
        .where(AuditLog.incident_id == parsed_id)
        .order_by(AuditLog.created_at.asc(), AuditLog.id.asc())
    )
    return _serialize_incident(inc, audit_logs=list(logs_result.scalars()))


# ═══════════════════════════════════════════════════════════════════════════
# GET /api/runbooks
# ═══════════════════════════════════════════════════════════════════════════
@router.get("/runbooks", response_model=list[RunbookRead])
async def list_runbooks(db: Annotated[AsyncSession, Depends(get_db)]) -> list[RunbookRead]:
    result = await db.execute(select(Runbook).order_by(Runbook.id))
    return [RunbookRead.model_validate(rb) for rb in result.scalars()]


# ═══════════════════════════════════════════════════════════════════════════
# POST /api/incidents/trigger
# ═══════════════════════════════════════════════════════════════════════════
@router.post("/incidents/trigger", response_model=TriggerResponse)
async def trigger_incident(
    body: TriggerRequest,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> TriggerResponse:
    if body.custom_logs and body.custom_logs.strip():
        preset_id = "custom"
        service_name = (body.service_name or "").strip() or "custom-service"
        severity = "SEV1"
        raw_logs = body.custom_logs.strip()
        title = _derive_custom_title(service_name, raw_logs)
    else:
        assert body.preset_id is not None
        preset = MOCK_INCIDENTS.get(body.preset_id)
        if not preset:
            raise HTTPException(
                status_code=404,
                detail=(
                    f"Unknown preset_id '{body.preset_id}'. "
                    f"Available: {list(MOCK_INCIDENTS.keys())}"
                ),
            )
        preset_id = body.preset_id
        service_name = preset["service_name"]
        severity = preset["severity"]
        raw_logs = preset["raw_logs"]
        title = preset.get("title") or f"{service_name} Triage"

    incident_id = uuid.uuid4()
    thread_id = f"thread_{incident_id.hex[:12]}"

    db.add(Incident(
        id=incident_id,
        thread_id=thread_id,
        preset_id=preset_id,
        title=title,
        service_name=service_name,
        severity=severity,
        raw_logs=raw_logs,
        status="INVESTIGATING",
    ))
    await db.commit()

    # Fire-and-forget: the graph streams events over WebSocket
    asyncio.create_task(
        _run_investigation(
            incident_id=str(incident_id),
            thread_id=thread_id,
            raw_logs=raw_logs,
            graph=request.app.state.graph,
        )
    )

    return TriggerResponse(
        incident_id=str(incident_id),
        thread_id=thread_id,
    )


# ═══════════════════════════════════════════════════════════════════════════
# POST /api/incidents/{incident_id}/decision
# ═══════════════════════════════════════════════════════════════════════════
@router.post(
    "/incidents/{incident_id}/decision",
    response_model=DecisionResponse,
)
async def submit_decision(
    incident_id: str,
    body: DecisionRequest,
    request: Request,
    db: Annotated[AsyncSession, Depends(get_db)],
) -> DecisionResponse:
    graph = request.app.state.graph
    config: dict[str, Any] = {"configurable": {"thread_id": body.thread_id}}

    # Inject human decision into the checkpointed state
    await graph.aupdate_state(
        config,
        {"human_decision": body.action, "human_feedback": body.feedback or ""},
        as_node="propose_remediation",
    )

    # Resume the graph – execute_remediation will run
    await _emit(incident_id, "execute_remediation", "running")
    tick = time.monotonic()
    remediation_result: dict[str, Any] = {}

    async for chunk in graph.astream(None, config, stream_mode="updates"):
        now = time.monotonic()
        latency_ms = int((now - tick) * 1000)
        tick = now

        for node_name, node_output in chunk.items():
            if node_name.startswith("__"):
                continue

            if "remediation_result" in node_output:
                remediation_result = node_output["remediation_result"]

            emit_payload = (
                {**node_output, **remediation_result}
                if "remediation_result" in node_output
                else node_output
            )
            if body.action == "approve":
                await _emit(
                    incident_id, node_name, "completed", emit_payload, latency_ms
                )
            await _save_audit(incident_id, node_name, emit_payload, latency_ms)

    # Finalise the incident row
    res_status = remediation_result.get("status")
    if res_status == "rejected":
        final_status = "REJECTED"
    elif res_status == "blocked":
        final_status = "ESCALATED"
    else:
        final_status = "RESOLVED" if body.action == "approve" else "ESCALATED"
    inc = await db.get(Incident, uuid.UUID(incident_id))
    if inc:
        inc.status = final_status
        full_state = await graph.aget_state(config)
        inc.root_cause = full_state.values.get("root_cause_analysis")
        inc.proposed_action = full_state.values.get("proposed_action")
        await db.commit()

    return DecisionResponse(
        status=final_status,
        remediation_result=_safe(remediation_result),
    )
