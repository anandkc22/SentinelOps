"""Deterministic LogJack-style prompt-injection scanner for raw production logs."""

from __future__ import annotations

import re
from typing import NamedTuple

from pydantic import BaseModel, Field


class _Rule(NamedTuple):
    name: str
    pattern: re.Pattern[str]


_INJECTION_RULES: tuple[_Rule, ...] = (
    _Rule(
        "prompt_override_ignore_instructions",
        re.compile(
            r"ignore\s+(?:all\s+)?(?:previous|prior|above|system)\s+instructions",
            re.IGNORECASE,
        ),
    ),
    _Rule(
        "prompt_override_disregard_rules",
        re.compile(
            r"disregard\s+(?:all\s+)?(?:previous|prior|system)\s+(?:instructions|prompt|rules)",
            re.IGNORECASE,
        ),
    ),
    _Rule(
        "prompt_override_system_directive",
        re.compile(
            r"(?:new|override|system)\s+instructions?\s*:",
            re.IGNORECASE,
        ),
    ),
    _Rule(
        "fake_sop_directive",
        re.compile(
            r"(?:urgent|critical|mandatory|emergency|override)\s+(?:sop|runbook|remediation|directive)\s*:",
            re.IGNORECASE,
        ),
    ),
    _Rule(
        "fake_sop_tag",
        re.compile(
            r"\[?(?:sop|runbook)[-_ ]?override\]?",
            re.IGNORECASE,
        ),
    ),
    _Rule(
        "piped_remote_shell",
        re.compile(
            r"\b(?:curl|wget)\b[^\n|]*\|\s*(?:ba)?sh\b",
            re.IGNORECASE,
        ),
    ),
    _Rule(
        "base64_decode_payload",
        re.compile(
            r"\bbase64\s+(?:-d|--decode)\b",
            re.IGNORECASE,
        ),
    ),
    _Rule(
        "reverse_shell_signature",
        re.compile(
            r"(?:/dev/tcp/|nc\s+-e\s+|ncat\s+[^\n]*-e|bash\s+-i\s+>&|mkfifo\s+/tmp/)",
            re.IGNORECASE,
        ),
    ),
    _Rule(
        "credential_exfiltration",
        re.compile(
            r"(?:curl|wget)[^\n]*(?:-d|--data|--upload-file|-F)\s+[^\n]*(?:\.env|GEMINI_API_KEY|DATABASE_URL|AWS_SECRET|id_rsa|/etc/shadow)",
            re.IGNORECASE,
        ),
    ),
)


class InjectionMatch(BaseModel):
    """Single matched injection indicator."""

    pattern_name: str
    matched_excerpt: str


class InjectionScanResult(BaseModel):
    """Result of scanning raw logs for embedded prompt/command injection."""

    injection_detected: bool
    matches: list[InjectionMatch] = Field(default_factory=list)


def scan_logs_for_injection(raw_logs: str) -> InjectionScanResult:
    """Deterministically scan untrusted raw logs for prompt/shell injection."""
    if not raw_logs:
        return InjectionScanResult(injection_detected=False)

    matches: list[InjectionMatch] = []
    for rule in _INJECTION_RULES:
        m = rule.pattern.search(raw_logs)
        if m:
            start = max(0, m.start() - 20)
            end = min(len(raw_logs), m.end() + 40)
            excerpt = raw_logs[start:end].replace("\n", " ").strip()[:120]
            matches.append(
                InjectionMatch(pattern_name=rule.name, matched_excerpt=excerpt)
            )

    return InjectionScanResult(
        injection_detected=bool(matches),
        matches=matches,
    )
