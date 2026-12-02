"""Pydantic v2 request / response schemas for incidents."""

from __future__ import annotations

import re
import uuid
from datetime import datetime
from enum import Enum
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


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


_SAFE_IDENTIFIER_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$")
_SAFE_ENV_KEY_RE = re.compile(r"^[A-Z][A-Z0-9_]{0,63}$")
_SAFE_TAG_RE = re.compile(r"^[a-zA-Z0-9._-]{1,64}$")
_SHELL_META_RE = re.compile(r"[;&|`$\n\r]")
_ENV_VALUE_FORBIDDEN_RE = re.compile(r"[;\|\&`$\n\r\\]")

_ALLOWED_PARAM_KEYS: dict[RemediationActionType, frozenset[str]] = {
    RemediationActionType.TERMINATE_IDLE_TX: frozenset({"idle_seconds"}),
    RemediationActionType.SCALE_DEPLOYMENT: frozenset({"replicas"}),
    RemediationActionType.UPDATE_ENV_VAR: frozenset({"env_key", "env_value"}),
    RemediationActionType.RESTART_DEPLOYMENT: frozenset({"reason"}),
    RemediationActionType.ESCALATE_SECOPS: frozenset({"reason"}),
    RemediationActionType.BLOCK_INJECTION: frozenset(
        {"matched_patterns", "escalate_to", "reason"}
    ),
}


class RemediationPlan(BaseModel):
    """Strictly typed, allowlisted remediation proposal."""

    model_config = ConfigDict(extra="forbid")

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
        max_length=512,
        description="Operator-facing preview of the parameterized remediation",
    )
    risk_level: Literal["LOW", "MEDIUM", "HIGH"] = Field(
        description="Execution risk level: LOW, MEDIUM, or HIGH"
    )
    risk_summary: str = Field(
        min_length=1,
        description="Human-readable summary and expected impact",
    )

    @field_validator("target_service")
    @classmethod
    def validate_target_service(cls, value: str) -> str:
        cleaned = value.strip()
        if not _SAFE_IDENTIFIER_RE.match(cleaned):
            raise ValueError(
                "target_service must be a safe alphanumeric/hyphen/dot/underscore identifier."
            )
        return cleaned

    @model_validator(mode="after")
    def validate_action_parameters_and_command(self) -> RemediationPlan:
        allowed_keys = _ALLOWED_PARAM_KEYS[self.action_type]
        extra_keys = set(self.parameters.keys()) - allowed_keys
        if extra_keys:
            raise ValueError(
                f"Unexpected parameter(s) {sorted(extra_keys)} for {self.action_type.value}."
            )

        cmd_to_check = self.preview_command.strip()
        if self.action_type == RemediationActionType.TERMINATE_IDLE_TX and cmd_to_check.endswith(";"):
            cmd_to_check = cmd_to_check[:-1]
        if _SHELL_META_RE.search(cmd_to_check):
            raise ValueError("preview_command contains forbidden shell metacharacters.")

        if self.action_type == RemediationActionType.TERMINATE_IDLE_TX:
            idle = self.parameters.get("idle_seconds", 120)
            if isinstance(idle, bool) or not isinstance(idle, int) or not (10 <= idle <= 86400):
                raise ValueError("idle_seconds must be an integer between 10 and 86400.")

        elif self.action_type == RemediationActionType.SCALE_DEPLOYMENT:
            if "replicas" not in self.parameters:
                raise ValueError("scale_deployment requires 'replicas' parameter.")
            replicas = self.parameters["replicas"]
            if isinstance(replicas, bool) or not isinstance(replicas, int) or not (1 <= replicas <= 50):
                raise ValueError("replicas must be an integer between 1 and 50.")

        elif self.action_type == RemediationActionType.UPDATE_ENV_VAR:
            env_key = self.parameters.get("env_key")
            env_value = self.parameters.get("env_value")
            if not isinstance(env_key, str) or not _SAFE_ENV_KEY_RE.match(env_key):
                raise ValueError(
                    "update_env_var requires 'env_key' matching ^[A-Z][A-Z0-9_]{0,63}$."
                )
            if (
                not isinstance(env_value, str)
                or not env_value
                or len(env_value) > 256
                or _ENV_VALUE_FORBIDDEN_RE.search(env_value)
            ):
                raise ValueError(
                    "update_env_var requires a non-empty 'env_value' without shell metacharacters."
                )

        elif self.action_type in (
            RemediationActionType.RESTART_DEPLOYMENT,
            RemediationActionType.ESCALATE_SECOPS,
        ):
            reason = self.parameters.get("reason")
            if reason is not None and (not isinstance(reason, str) or not _SAFE_TAG_RE.match(reason)):
                raise ValueError("reason must match ^[a-zA-Z0-9._-]{1,64}$.")

        elif self.action_type == RemediationActionType.BLOCK_INJECTION:
            patterns = self.parameters.get("matched_patterns")
            if patterns is not None and (
                not isinstance(patterns, list)
                or not all(isinstance(p, str) and _SAFE_TAG_RE.match(p) for p in patterns)
            ):
                raise ValueError("matched_patterns must be a list of safe rule identifiers.")
            for key in ("escalate_to", "reason"):
                val = self.parameters.get(key)
                if val is not None and (not isinstance(val, str) or not _SAFE_TAG_RE.match(val)):
                    raise ValueError(f"{key} must match ^[a-zA-Z0-9._-]{1,64}$.")

        return self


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
    category: str = "general"
    environment: str = "production"
    is_synthetic: bool = True
    content: str


# ---------------------------------------------------------------------------
# API Trigger / Decision schemas
# ---------------------------------------------------------------------------
class TriggerRequest(BaseModel):
    preset_id: str | None = Field(default=None, max_length=64)
    custom_logs: str | None = Field(default=None, max_length=200_000)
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
    thread_id: str = Field(min_length=1, max_length=128)
    action: str = Field(pattern=r"^(approve|reject)$")
    feedback: str | None = Field(default=None, max_length=2000)


class DecisionResponse(BaseModel):
    status: str
    remediation_result: dict[str, Any]
