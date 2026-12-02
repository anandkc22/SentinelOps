"""REST API routes for incident management."""

from __future__ import annotations

import asyncio
import re
import time
import uuid
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.graph import strip_irrelevant_runbook_mentions
from app.agent.guardrails import redact_log_secrets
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

# Per-incident lock to serialize concurrent approval/rejection requests
_decision_locks: dict[str, asyncio.Lock] = {}
_active_tasks: set[asyncio.Task[None]] = set()
INVESTIGATION_TIMEOUT_SECONDS: float = 120.0


async def cancel_active_investigations() -> None:
    """Cancel any in-flight investigation background tasks during app shutdown."""
    tasks = list(_active_tasks)
    for task in tasks:
        task.cancel()
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)
    _active_tasks.clear()


def _get_decision_lock(incident_id: str) -> asyncio.Lock:
    lock = _decision_locks.get(incident_id)
    if lock is None:
        lock = asyncio.Lock()
        _decision_locks[incident_id] = lock
    return lock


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
        if output.get("triggered_retry"):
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
        async def _stream_investigation() -> None:
            nonlocal tick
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

                    nxt = _predict_next(node_name, node_output)
                    if nxt:
                        await _emit(incident_id, nxt, "running")

        await asyncio.wait_for(
            _stream_investigation(), timeout=INVESTIGATION_TIMEOUT_SECONDS
        )

        # ── Check whether graph paused at the HITL interrupt ───────────
        state = await graph.aget_state(config)
        is_paused_at_hitl = bool(state.next) or (
            bool(state.values.get("proposed_action"))
            and not state.values.get("remediation_result")
        )
        if is_paused_at_hitl:  # paused at HITL interrupt after propose_remediation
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
                "extracted_log_evidence": parsed,
                "confidence_score": rca.get("confidence", 0.85),
                "citation_verified": rca.get("citation_verified", True),
                "cited_runbook_ids": rca.get("cited_runbook_ids", []),
                "no_relevant_runbooks": bool(
                    state.values.get(
                        "no_relevant_runbooks", rca.get("no_relevant_runbooks", False)
                    )
                ),
                "injection_detected": bool(state.values.get("injection_detected", False)),
                "injection_evidence": state.values.get("injection_evidence") or [],
                "secrets_redacted": bool(state.values.get("secrets_redacted", False)),
                "redacted_secret_types": state.values.get("redacted_secret_types") or [],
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

    except TimeoutError:
        msg = f"Investigation timed out after {int(INVESTIGATION_TIMEOUT_SECONDS)}s."
        await _emit(incident_id, "system", "failed", {"error": msg})
        await _save_audit(incident_id, "system", {"error": msg}, 0)
        async with async_session_factory() as session:
            inc = await session.get(Incident, uuid.UUID(incident_id))
            if inc:
                inc.status = "FAILED"
                await session.commit()
    except asyncio.CancelledError:
        msg = "Investigation cancelled during server shutdown."
        await _emit(incident_id, "system", "failed", {"error": msg})
        async with async_session_factory() as session:
            inc = await session.get(Incident, uuid.UUID(incident_id))
            if inc:
                inc.status = "FAILED"
                await session.commit()
        raise
    except Exception as exc:  # noqa: BLE001
        safe_err = redact_log_secrets(str(exc))
        await _emit(incident_id, "system", "failed", {"error": safe_err})
        await _save_audit(incident_id, "system", {"error": safe_err}, 0)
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

    safe_raw_log = redact_log_secrets(i.raw_logs)
    payload: dict[str, Any] = {
        "id": str(i.id),
        "short_id": short_id,
        "ticket_id": short_id,
        "thread_id": i.thread_id,
        "preset_id": i.preset_id,
        "title": _derive_incident_title(i),
        "service_name": i.service_name,
        "severity": i.severity,
        "raw_log": safe_raw_log,
        "raw_stack_trace": safe_raw_log,
        "status": i.status,
        "root_cause": root_cause,
        "summary": summary,
        "confidence_score": rca.get("confidence") if rca else None,
        "citation_verified": rca.get("citation_verified") if rca else None,
        "cited_runbook_ids": rca.get("cited_runbook_ids") if rca else None,
        "no_relevant_runbooks": rca.get("no_relevant_runbooks") if rca else None,
        "action_type": action_type,
        "target_service": act.get("target_service") if act else None,
        "parameters": act.get("parameters") if act else None,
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

        parser_log = next(
            (
                log
                for log in reversed(serialized_logs)
                if log["node_name"] == "log_parser"
            ),
            None,
        )
        if parser_log:
            p_payload = parser_log["payload"]
            if isinstance(p_payload.get("parsed_error"), dict):
                payload["extracted_log_evidence"] = p_payload["parsed_error"]
            if "secrets_redacted" in p_payload:
                payload["secrets_redacted"] = bool(p_payload["secrets_redacted"])
            if isinstance(p_payload.get("redacted_secret_types"), list):
                payload["redacted_secret_types"] = p_payload["redacted_secret_types"]
            if "injection_detected" in p_payload:
                payload["injection_detected"] = bool(p_payload["injection_detected"])
            if isinstance(p_payload.get("injection_evidence"), list):
                payload["injection_evidence"] = p_payload["injection_evidence"]

        rag_log = next(
            (
                log
                for log in reversed(serialized_logs)
                if log["node_name"] == "runbook_rag"
            ),
            None,
        )
        if rag_log:
            rag_payload = rag_log["payload"]
            if isinstance(rag_payload.get("retrieved_runbooks"), list):
                payload["retrieved_runbooks"] = rag_payload["retrieved_runbooks"]
            if "no_relevant_runbooks" in rag_payload:
                payload["no_relevant_runbooks"] = bool(rag_payload["no_relevant_runbooks"])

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
async def list_incidents(
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: int = Query(default=50, ge=1, le=200),
) -> list[dict[str, Any]]:
    result = await db.execute(
        select(Incident).order_by(Incident.created_at.desc()).limit(limit)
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
async def list_runbooks(
    db: Annotated[AsyncSession, Depends(get_db)],
    service_name: str | None = None,
    category: str | None = None,
    environment: str | None = None,
) -> list[RunbookRead]:
    stmt = select(Runbook)
    if service_name:
        stmt = stmt.where(Runbook.service_name.ilike(service_name.strip()))
    if category:
        stmt = stmt.where(Runbook.category.ilike(category.strip()))
    if environment:
        stmt = stmt.where(Runbook.environment.ilike(environment.strip()))
    result = await db.execute(stmt.order_by(Runbook.id))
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
        raw_logs = redact_log_secrets(body.custom_logs.strip())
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

    # Fire-and-forget: the graph streams events over WebSocket (tracked for clean shutdown)
    task = asyncio.create_task(
        _run_investigation(
            incident_id=str(incident_id),
            thread_id=thread_id,
            raw_logs=raw_logs,
            graph=request.app.state.graph,
        )
    )
    _active_tasks.add(task)
    task.add_done_callback(_active_tasks.discard)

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
    try:
        parsed_id = uuid.UUID(incident_id)
    except ValueError as exc:
        raise HTTPException(
            status_code=400, detail="Invalid incident_id format."
        ) from exc

    lock = _get_decision_lock(incident_id)
    async with lock:
        inc = await db.get(Incident, parsed_id)
        if not inc:
            raise HTTPException(status_code=404, detail="Incident not found.")

        if inc.thread_id != body.thread_id:
            raise HTTPException(
                status_code=400,
                detail="thread_id does not match the target incident.",
            )

        # Idempotent handling for already-decided terminal incidents
        if inc.status in ("RESOLVED", "ESCALATED", "REJECTED"):
            if inc.status == "RESOLVED" and body.action == "reject":
                raise HTTPException(
                    status_code=409,
                    detail="Incident is already RESOLVED and cannot be rejected.",
                )
            if inc.status in ("ESCALATED", "REJECTED") and body.action == "approve":
                raise HTTPException(
                    status_code=409,
                    detail=f"Incident is already {inc.status} and cannot be approved.",
                )

            logs_res = await db.execute(
                select(AuditLog)
                .where(
                    AuditLog.incident_id == parsed_id,
                    AuditLog.node_name == "execute_remediation",
                )
                .order_by(AuditLog.id.desc())
            )
            existing_log = next(iter(logs_res.scalars()), None)
            existing_receipt: dict[str, Any] = {}
            if existing_log and isinstance(existing_log.payload, dict):
                rem = existing_log.payload.get("remediation_result")
                existing_receipt = (
                    dict(rem) if isinstance(rem, dict) else dict(existing_log.payload)
                )
            if not existing_receipt:
                short_id = _short_incident_id(parsed_id)
                existing_receipt = {
                    "status": "executed" if inc.status == "RESOLVED" else "escalated",
                    "action": inc.proposed_action or {},
                    "ticket_id": short_id,
                    "summary": (
                        "Allowlisted remediation already executed."
                        if inc.status == "RESOLVED"
                        else "Incident already escalated."
                    ),
                }
            existing_receipt["idempotent_replay"] = True
            return DecisionResponse(
                status=inc.status,
                remediation_result=_safe(existing_receipt),
            )

        if inc.status != "AWAITING_APPROVAL":
            raise HTTPException(
                status_code=409,
                detail=f"Incident is in status '{inc.status}' and is not awaiting approval.",
            )

        graph = request.app.state.graph
        config: dict[str, Any] = {"configurable": {"thread_id": body.thread_id}}

        checkpoint_state = await graph.aget_state(config)
        if not checkpoint_state or not getattr(checkpoint_state, "values", None):
            raise HTTPException(
                status_code=409,
                detail="No saved workflow checkpoint found for this thread_id.",
            )

        # Inject human decision into the checkpointed state
        await graph.aupdate_state(
            config,
            {"human_decision": body.action, "human_feedback": body.feedback or ""},
            as_node="propose_remediation",
        )

        tick = time.monotonic()
        remediation_result: dict[str, Any] = {}

        if body.action == "approve":
            await _emit(incident_id, "execute_remediation", "running")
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
                    await _emit(
                        incident_id, node_name, "completed", emit_payload, latency_ms
                    )
                    await _save_audit(incident_id, node_name, emit_payload, latency_ms)

            res_status = remediation_result.get("status")
            if res_status == "rejected":
                final_status = "REJECTED"
            elif res_status == "blocked":
                final_status = "ESCALATED"
            else:
                final_status = "RESOLVED"
        else:
            # Rejection path: graph routes directly to END without entering execute_remediation
            async for _chunk in graph.astream(None, config, stream_mode="updates"):
                pass
            latency_ms = int((time.monotonic() - tick) * 1000)
            short_id = _short_incident_id(parsed_id)
            proposed = (
                inc.proposed_action
                or checkpoint_state.values.get("proposed_action")
                or {}
            )
            remediation_result = {
                "status": "escalated",
                "receipt_id": f"rcpt_rej_{parsed_id.hex[:12]}",
                "action": proposed,
                "ticket_id": short_id,
                "summary": "Rejected by operator — incident escalated to senior on-call.",
                "output": "Rejected — incident escalated to senior on-call.",
                "escalated_at": datetime.now(UTC).isoformat(),
                "feedback": body.feedback or "",
            }
            audit_payload = {
                "remediation_result": remediation_result,
                "human_decision": "reject",
                "feedback": body.feedback or "",
            }
            await _emit(
                incident_id, "execute_remediation", "rejected", remediation_result, latency_ms
            )
            await _save_audit(incident_id, "execute_remediation", audit_payload, latency_ms)
            final_status = "ESCALATED"

        inc.status = final_status
        full_state = await graph.aget_state(config)
        inc.root_cause = full_state.values.get("root_cause_analysis") or inc.root_cause
        inc.proposed_action = full_state.values.get("proposed_action") or inc.proposed_action
        await db.commit()

        return DecisionResponse(
            status=final_status,
            remediation_result=_safe(remediation_result),
        )
