"""WebSocket connection manager and endpoint for real-time incident streaming."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from sqlalchemy import select
from starlette.websockets import WebSocketState

from app.db.models import AuditLog, Incident
from app.db.session import async_session_factory

ws_router = APIRouter()


# ═══════════════════════════════════════════════════════════════════════════
# Connection manager (per-incident fan-out)
# ═══════════════════════════════════════════════════════════════════════════
class ConnectionManager:
    """Tracks WebSocket connections grouped by incident_id."""

    def __init__(self) -> None:
        self._connections: dict[str, list[WebSocket]] = {}

    async def connect(self, incident_id: str, ws: WebSocket) -> None:
        await ws.accept()
        self._connections.setdefault(incident_id, []).append(ws)

    def disconnect(self, incident_id: str, ws: WebSocket) -> None:
        conns = self._connections.get(incident_id, [])
        if ws in conns:
            conns.remove(ws)
        if not conns:
            self._connections.pop(incident_id, None)

    async def broadcast(self, incident_id: str, data: dict[str, Any]) -> None:
        """Send JSON payload to every WebSocket subscribed to *incident_id*."""
        for ws in list(self._connections.get(incident_id, [])):
            try:
                if ws.client_state == WebSocketState.CONNECTED:
                    await ws.send_json(data)
            except Exception:  # noqa: BLE001
                self.disconnect(incident_id, ws)


manager = ConnectionManager()


# ═══════════════════════════════════════════════════════════════════════════
# WebSocket endpoint
# ═══════════════════════════════════════════════════════════════════════════
@ws_router.websocket("/ws/incidents/{incident_id}")
async def incident_websocket(websocket: WebSocket, incident_id: str) -> None:
    """Stream live node events and replay history on connect."""
    await manager.connect(incident_id, websocket)
    try:
        # ── Replay completed audit-log events so late joiners catch up ──
        async with async_session_factory() as session:
            rows = await session.execute(
                select(AuditLog)
                .where(AuditLog.incident_id == uuid.UUID(incident_id))
                .order_by(AuditLog.created_at)
            )
            for log in rows.scalars():
                await websocket.send_json({
                    "node": log.node_name,
                    "status": "completed",
                    "payload": log.payload,
                    "latency_ms": log.latency_ms,
                    "timestamp": log.created_at.isoformat(),
                })

            # If the graph is paused at HITL, tell the client immediately
            inc = await session.get(Incident, uuid.UUID(incident_id))
            if inc and inc.status == "AWAITING_APPROVAL":
                rca = inc.root_cause if isinstance(inc.root_cause, dict) else {}
                act = inc.proposed_action if isinstance(inc.proposed_action, dict) else {}
                await websocket.send_json({
                    "node": "execute_remediation",
                    "status": "waiting_approval",
                    "payload": {
                        "headline": rca.get("root_cause", "Root cause identified"),
                        "summary": rca.get("reasoning") or rca.get("root_cause", ""),
                        "affected_module": inc.service_name,
                        "confidence_score": rca.get("confidence", 0.85),
                        "proposed_action": act.get("risk_summary") or act.get("description", ""),
                        "proposed_command": act.get("preview_command") or act.get("command", ""),
                        "risk_assessment": (
                            f"{str(act.get('risk_level', 'MEDIUM')).removeprefix('Risk:').strip()} — "
                            f"{act.get('risk_summary') or act.get('estimated_impact', '')}"
                        ).strip(" —"),
                        "checkpoint_id": inc.thread_id,
                    },
                    "latency_ms": 0,
                    "timestamp": datetime.now(UTC).isoformat(),
                })

        # ── Keep connection alive; live events arrive via broadcast() ──
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        manager.disconnect(incident_id, websocket)
