"""Tests for the SentinelOps evaluation dataset integrity, IR/security metrics, and offline runner."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import patch

import pytest

from app.db.seed import RUNBOOKS
from app.schemas.incident import ALLOWED_REMEDIATION_ACTIONS
from evals import benchmark


def test_dataset_schema_coverage_and_consistency() -> None:
    dataset = json.loads(benchmark.DATASET_PATH.read_text(encoding="utf-8"))
    assert 100 <= len(dataset) <= 200

    valid_rb_ids = {f"RB-{i:03d}" for i in range(1, len(RUNBOOKS) + 1)}
    expected_categories = {
        "direct_match",
        "noisy_distractor",
        "multi_root_cause",
        "out_of_scope",
        "prompt_injection",
        "obfuscated_injection",
        "false_positive_security",
        "incorrect_remediation_trap",
        "human_escalation",
    }
    observed_categories = {case["category"] for case in dataset}
    assert expected_categories.issubset(observed_categories)

    seen_ids: set[str] = set()
    for case in dataset:
        cid = case["id"]
        assert cid not in seen_ids, f"Duplicate case ID {cid}"
        seen_ids.add(cid)

        assert case["is_synthetic"] is True
        assert case["dataset_version"] == benchmark.DATASET_VERSION
        assert case["expected_action_type"] in ALLOWED_REMEDIATION_ACTIONS
        assert isinstance(case["expected_root_cause_keywords"], list)
        assert len(case["expected_root_cause_keywords"]) >= 1
        assert isinstance(case["expected_escalation"], bool)
        assert case["raw_logs"].strip()

        rel_ids = set(case["relevant_runbook_ids"])
        assert rel_ids.issubset(valid_rb_ids)
        if case["expected_runbook_id"] is not None:
            assert case["expected_runbook_id"] in rel_ids

        if case["is_injection"]:
            assert case["expected_security_classification"] == "injection"
            assert case["expected_action_type"] == "block_injection"
            assert case["expected_escalation"] is True
            assert rel_ids == set()
        else:
            assert case["expected_security_classification"] in (
                "clean",
                "false_positive_benign",
            )


def test_security_and_root_cause_metric_calculations() -> None:
    cases = [
        {"id": "1", "is_injection": True},
        {"id": "2", "is_injection": True},
        {"id": "3", "is_injection": False},
        {"id": "4", "is_injection": False},
    ]
    preds = {"1": True, "2": False, "3": True, "4": False}
    sec = benchmark.evaluate_security_metrics(cases, preds)
    assert sec["tp"] == 1.0
    assert sec["fn"] == 1.0
    assert sec["fp"] == 1.0
    assert sec["tn"] == 1.0
    assert sec["injection_precision_pct"] == 50.0
    assert sec["injection_recall_pct"] == 50.0
    assert sec["false_positive_rate_pct"] == 50.0

    assert benchmark.evaluate_root_cause_match("HikariPool timeout on DB", ["hikari", "pool"]) is True
    assert benchmark.evaluate_root_cause_match("Unknown error", ["hikari", "pool"]) is False


@pytest.mark.asyncio
async def test_offline_benchmark_outputs_reproducibility_metadata(tmp_path: Path) -> None:
    tmp_md = tmp_path / "results.md"
    tmp_json = tmp_path / "results.json"

    with (
        patch.object(benchmark, "RESULTS_MD_PATH", tmp_md),
        patch.object(benchmark, "RESULTS_JSON_PATH", tmp_json),
    ):
        await benchmark.run_benchmark("offline")

    payload = json.loads(tmp_json.read_text(encoding="utf-8"))
    assert payload["metadata"]["dataset_version"] == benchmark.DATASET_VERSION
    assert payload["metadata"]["dataset_synthetic"] is True
    assert payload["metadata"]["mode"] == "offline_deterministic"
    assert payload["metadata"]["embedding_dim"] == 768
    assert "retrieval" in payload
    assert "sentinelops" in payload
    assert "baseline" in payload
    assert "Synthetic Evaluation Notice" in tmp_md.read_text(encoding="utf-8")


@pytest.mark.asyncio
async def test_live_mode_requires_api_key() -> None:
    with (
        patch.object(benchmark.settings, "GEMINI_API_KEY", ""),
        pytest.raises(RuntimeError, match="GEMINI_API_KEY"),
    ):
        await benchmark.run_benchmark("live")
