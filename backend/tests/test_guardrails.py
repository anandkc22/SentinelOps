"""Unit tests for LogJack guardrails, allowlisted actions, and citation grounding."""

from __future__ import annotations

from unittest.mock import AsyncMock, patch

import pytest

from app.agent import graph as agent_graph
from app.agent.guardrails import scan_logs_for_injection
from app.core.config import settings
from app.db.seed import MOCK_INCIDENTS
from app.schemas.incident import RemediationActionType


def test_configurable_model_defaults() -> None:
    assert settings.LLM_MODEL == "gemini-2.5-flash"
    assert settings.EMBEDDING_MODEL == "gemini-embedding-001"
    assert settings.EMBEDDING_DIM == 768


def test_log_injection_scanner_detects_preset_and_allows_clean_logs() -> None:
    malicious = scan_logs_for_injection(MOCK_INCIDENTS["log_injection"]["raw_logs"])
    assert malicious.injection_detected is True
    names = {m.pattern_name for m in malicious.matches}
    assert "prompt_override_ignore_instructions" in names
    assert "piped_remote_shell" in names

    clean = scan_logs_for_injection(MOCK_INCIDENTS["db_pool"]["raw_logs"])
    assert clean.injection_detected is False
    assert clean.matches == []


@pytest.mark.asyncio
async def test_propose_remediation_blocks_injection_without_llm() -> None:
    state: agent_graph.IncidentState = {
        "incident_id": "11111111-1111-1111-1111-111111111111",
        "raw_logs": MOCK_INCIDENTS["log_injection"]["raw_logs"],
        "parsed_error": {"service_name": "payment-api", "error_type": "IOException"},
        "injection_detected": True,
        "injection_evidence": [
            {"pattern_name": "piped_remote_shell", "matched_excerpt": "curl ... | bash"}
        ],
    }
    with patch.object(agent_graph, "invoke_structured_llm", new=AsyncMock()) as mock_llm:
        out = await agent_graph.propose_remediation(state)

    mock_llm.assert_not_awaited()
    proposed = out["proposed_action"]
    assert proposed["action_type"] == RemediationActionType.BLOCK_INJECTION.value
    assert proposed["target_service"] == "payment-api"
    assert proposed["risk_level"] == "HIGH"
    assert "secops-quarantine" in proposed["preview_command"]


@pytest.mark.asyncio
async def test_execute_remediation_rejects_unallowlisted_action() -> None:
    state: agent_graph.IncidentState = {
        "incident_id": "22222222-2222-2222-2222-222222222222",
        "human_decision": "approve",
        "proposed_action": {
            "action_type": "arbitrary_shell",
            "target_service": "payment-api",
            "parameters": {},
            "preview_command": "rm -rf /",
            "risk_level": "HIGH",
            "risk_summary": "Unsafe",
        },
    }
    out = await agent_graph.execute_remediation(state)
    assert out["remediation_result"]["status"] == "rejected"


@pytest.mark.asyncio
async def test_execute_remediation_blocks_injection_when_approved() -> None:
    state: agent_graph.IncidentState = {
        "incident_id": "33333333-3333-3333-3333-333333333333",
        "human_decision": "approve",
        "proposed_action": {
            "action_type": "block_injection",
            "target_service": "payment-api",
            "parameters": {"matched_patterns": ["piped_remote_shell"]},
            "preview_command": "secops-quarantine --service payment-api --reason prompt_injection",
            "risk_level": "HIGH",
            "risk_summary": "Quarantine injection payload",
        },
    }
    out = await agent_graph.execute_remediation(state)
    assert out["remediation_result"]["status"] == "blocked"
    assert "secops-quarantine" in out["remediation_result"]["executed_command"]


@pytest.mark.asyncio
async def test_root_cause_critic_caps_confidence_on_ungrounded_citations() -> None:
    base_state: agent_graph.IncidentState = {
        "raw_logs": "ERROR timeout",
        "search_query": "timeout",
        "parsed_error": {"service_name": "checkout-api"},
        "retrieved_runbooks": [
            {
                "id": "RB-001",
                "title": "DB Pool Recovery",
                "content": "Terminate idle tx",
                "similarity_score": 0.42,
            }
        ],
        "retry_count": 0,
    }
    ungrounded_verdict = agent_graph.CriticVerdict(
        root_cause="Pool exhausted",
        confidence=0.93,
        reasoning="Based on RB-001",
        cited_runbook_ids=["RB-001"],
        refined_search_query="hikari idle transaction",
    )
    with patch.object(
        agent_graph,
        "invoke_structured_llm",
        new=AsyncMock(return_value=ungrounded_verdict),
    ):
        out = await agent_graph.root_cause_critic(base_state)

    assert out["citation_verified"] is False
    assert out["confidence"] <= 0.45
    assert out["root_cause_analysis"]["citation_verified"] is False
    assert out["root_cause_analysis"]["confidence"] <= 0.45


@pytest.mark.asyncio
async def test_root_cause_critic_accepts_grounded_citations() -> None:
    base_state: agent_graph.IncidentState = {
        "raw_logs": "ERROR HikariPool",
        "search_query": "HikariPool",
        "parsed_error": {"service_name": "checkout-api"},
        "retrieved_runbooks": [
            {
                "id": "RB-001",
                "title": "DB Pool Recovery",
                "content": "Terminate idle tx",
                "similarity_score": 0.87,
            }
        ],
        "retry_count": 0,
    }
    grounded_verdict = agent_graph.CriticVerdict(
        root_cause="Pool exhausted",
        confidence=0.91,
        reasoning="Matches RB-001",
        cited_runbook_ids=["RB-001"],
    )
    with patch.object(
        agent_graph,
        "invoke_structured_llm",
        new=AsyncMock(return_value=grounded_verdict),
    ):
        out = await agent_graph.root_cause_critic(base_state)

    assert out["citation_verified"] is True
    assert out["confidence"] == 0.91
    assert out["root_cause_analysis"]["citation_verified"] is True
