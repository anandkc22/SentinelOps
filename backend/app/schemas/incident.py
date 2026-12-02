"""Pydantic v2 request / response schemas for incidents."""

from __future__ import annotations

import uuid
from datetime import datetime
from enum import Enum
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


# ---------------------------------------------------------------------------
# Strict allowlisted remediation schemas
# ---------------------------------------------------------------------------
class RemediationActionType(str, Enum):
    """Strict allowlist of executable remediation action types."""

    TERMINATE_IDLE_TX = "terminate_idle_tx"
    SCALE_DEPLOYMENT = "scale_deployment"
    UPDATE_ENV_VAR = "update_env_var"
    RESTART_DEPLOYMENT = "restart_deployment"
    ESCALATE_SECOPS = "escalate_secops"
    BLOCK_INJECTION = "block_injection"


ALLOWED_REMEDIATION_ACTIONS: frozenset[str] = frozenset(
    action.value for action in RemediationActionType
)


class RemediationPlan(BaseModel):
    """Strictly typed, allowlisted remediation proposal."""

    action_type: RemediationActionType = Field(
        description="Allowlisted remediation action type"
    )
    target_service: str = Field(
        min_length=1,
        max_length=128,
        description="Target deployment, database, or service name",
    )
    parameters: dict[str, Any] = Field(
        default_factory=dict,
        description="Structured parameters for the allowlisted action",
    )
    preview_command: str = Field(
        min_length=1,
        description="Operator-facing preview of the parameterized remediation",
    )
    risk_level: Literal["LOW", "MEDIUM", "HIGH"] = Field(
        description="Execution risk level: LOW, MEDIUM, or HIGH"
    )
    risk_summary: str = Field(
        min_length=1,
        description="Human-readable summary and expected impact",
    )


# ---------------------------------------------------------------------------
# Incident schemas
# ---------------------------------------------------------------------------
class IncidentBase(BaseModel):
    service_name: str = Field(..., max_length=128)
    severity: str = Field(..., pattern=r"^(SEV1|SEV2|SEV3|SEV4)$")
    raw_logs: str


class IncidentCreate(IncidentBase):
    preset_id: str = Field(..., max_length=64)


class IncidentRead(IncidentBase):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    thread_id: str
    preset_id: str
    status: str
    root_cause: dict[str, Any] | None = None
    proposed_action: dict[str, Any] | None = None
    created_at: datetime


# ---------------------------------------------------------------------------
# AuditLog schemas
# ---------------------------------------------------------------------------
class AuditLogRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    incident_id: uuid.UUID
    node_name: str
    payload: dict[str, Any]
    latency_ms: int
    created_at: datetime


# ---------------------------------------------------------------------------
# Runbook schemas
# ---------------------------------------------------------------------------
class RunbookRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    title: str
    service_name: str
    content: str


# ---------------------------------------------------------------------------
# API Trigger / Decision schemas
# ---------------------------------------------------------------------------
class TriggerRequest(BaseModel):
    preset_id: str | None = Field(default=None, max_length=64)
    custom_logs: str | None = None
    service_name: str | None = Field(default=None, max_length=128)

    @model_validator(mode="after")
    def validate_source(self) -> TriggerRequest:
        has_preset = bool(self.preset_id and self.preset_id.strip())
        has_custom = bool(self.custom_logs and self.custom_logs.strip())
        if not has_preset and not has_custom:
            raise ValueError("Either 'preset_id' or 'custom_logs' must be provided.")
        return self


class TriggerResponse(BaseModel):
    incident_id: str
    thread_id: str
    status: str = "investigating"


class DecisionRequest(BaseModel):
    thread_id: str
    action: str = Field(pattern=r"^(approve|reject)$")
    feedback: str | None = None


class DecisionResponse(BaseModel):
    status: str
    remediation_result: dict[str, Any]
