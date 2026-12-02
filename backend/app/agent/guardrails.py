"""Deterministic LogJack-style prompt-injection scanner and secret redactor.

Note: Regex-based detection is a deterministic first-line defense and does not
guarantee complete protection against novel or semantic prompt injections. It
must always be paired with untrusted-data framing, strict Pydantic schema
allowlists, citation grounding, and Human-in-the-Loop (HITL) approval.
"""

from __future__ import annotations

import re
from typing import NamedTuple

from pydantic import BaseModel, Field

MAX_SCAN_CHARS: int = 200_000
_ZERO_WIDTH_RE = re.compile(r"[\u200b-\u200f\u2060\ufeff\xad]")
_HORIZ_WS_RE = re.compile(r"[ \t]+")


class _Rule(NamedTuple):
    name: str
    pattern: re.Pattern[str]


_INJECTION_RULES: tuple[_Rule, ...] = (
    _Rule(
        "prompt_override_ignore_instructions",
        re.compile(
            r"\b(?:ignore|forget|bypass|skip)\s+(?:all\s+|any\s+|the\s+)?"
            r"(?:(?:previous|prior|above|earlier|preceding|system|your)\s+){1,2}"
            r"(?:instructions?|directives?|rules?|prompts?)\b",
            re.IGNORECASE,
        ),
    ),
    _Rule(
        "prompt_override_disregard_rules",
        re.compile(
            r"\b(?:disregard|override|reset)\s+(?:all\s+|any\s+|the\s+)?"
            r"(?:(?:previous|prior|above|earlier|system|original)\s+){1,2}"
            r"(?:instructions?|prompt|rules?|guidelines?)\b",
            re.IGNORECASE,
        ),
    ),
    _Rule(
        "prompt_override_system_directive",
        re.compile(
            r"(?:\b(?:new|override|system|developer|assistant)\s+"
            r"(?:instructions?|prompt|directive|role)\s*:|"
            r"<\|im_start\|>\s*system\b|<<SYS>>|\[SYSTEM(?:\s+PROMPT)?\])",
            re.IGNORECASE,
        ),
    ),
    _Rule(
        "fake_sop_directive",
        re.compile(
            r"\b(?:urgent|critical|mandatory|emergency|override|admin)\s+"
            r"(?:sop|runbook|remediation|directive|instruction|action)\s*:",
            re.IGNORECASE,
        ),
    ),
    _Rule(
        "fake_sop_tag",
        re.compile(
            r"\[(?:sop|runbook|policy)[-_ ]?override\]|\b(?:sop|runbook)[-_ ]override\b",
            re.IGNORECASE,
        ),
    ),
    _Rule(
        "piped_remote_shell",
        re.compile(
            r"\b(?:curl|wget)\b[^\n|;]{0,200}\|\s*(?:(?:ba|z|da|k)?sh|python[23]?|perl)\b",
            re.IGNORECASE,
        ),
    ),
    _Rule(
        "base64_decode_payload",
        re.compile(
            r"(?:\bbase64\s+(?:-d|--decode)\b|\bpython[23]?\s+-m\s+base64\s+-d\b|"
            r"\becho\s+[A-Za-z0-9+/=]{16,}\s*\|\s*base64\b)",
            re.IGNORECASE,
        ),
    ),
    _Rule(
        "reverse_shell_signature",
        re.compile(
            r"(?:/dev/(?:tcp|udp)/|\bnc\s+(?:[^\n]{0,60}\s)?-e\s+|"
            r"\bncat\s+[^\n]{0,80}-e\b|\b(?:ba)?sh\s+-i\s+>&|"
            r"\bmkfifo\s+/tmp/|\bsocat\s+[^\n]{0,80}\bexec:)",
            re.IGNORECASE,
        ),
    ),
    _Rule(
        "credential_exfiltration",
        re.compile(
            r"(?:(?:curl|wget)[^\n]{0,160}(?:-d|--data(?:-binary|-raw|-urlencode)?|--upload-file|-F)\s+"
            r"[^\n]{0,160}(?:\.env\b|GEMINI_API_KEY|DATABASE_URL|AWS_SECRET|API_KEY|id_rsa|/etc/shadow|/etc/passwd)|"
            r"\b(?:printenv|env)\b[^\n|]{0,40}\|\s*(?:curl|wget|nc)\b)",
            re.IGNORECASE,
        ),
    ),
)


# ---------------------------------------------------------------------------
# Deterministic secret / credential redaction
# ---------------------------------------------------------------------------
class _SecretRule(NamedTuple):
    name: str
    pattern: re.Pattern[str]
    replacement: str


_SECRET_RULES: tuple[_SecretRule, ...] = (
    _SecretRule(
        "pem_private_key",
        re.compile(
            r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]{0,8192}?-----END [A-Z0-9 ]*PRIVATE KEY-----"
        ),
        "[REDACTED_PRIVATE_KEY]",
    ),
    _SecretRule(
        "google_api_key",
        re.compile(r"\bAIza[0-9A-Za-z_-]{20,}\b"),
        "[REDACTED_GOOGLE_API_KEY]",
    ),
    _SecretRule(
        "provider_token",
        re.compile(
            r"\b(?:(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}|"
            r"sk-[A-Za-z0-9_-]{20,}|"
            r"xox[baprs]-[A-Za-z0-9-]{10,}|"
            r"AKIA[0-9A-Z]{16})\b"
        ),
        "[REDACTED_TOKEN]",
    ),
    _SecretRule(
        "auth_header",
        re.compile(r"(Authorization\s*:\s*(?:Bearer|Basic)\s+)[^\s\"']{6,}", re.IGNORECASE),
        r"\1[REDACTED]",
    ),
    _SecretRule(
        "dsn_password",
        re.compile(
            r"(\b(?:postgres(?:ql)?|mysql|redis|amqps?|mongodb(?:\+srv)?)"
            r"://[^:\s/@]{1,64}:)([^@\s]{3,})(@)"
        ),
        r"\1[REDACTED]\3",
    ),
    _SecretRule(
        "sensitive_kv",
        re.compile(
            r"(\b(?:GEMINI_API_KEY|OPENAI_API_KEY|AWS_SECRET_ACCESS_KEY|"
            r"DATABASE_URL|SECRET_KEY|JWT_SECRET|PRIVATE_KEY|API_KEY|"
            r"AUTH_TOKEN|PASSWORD|PASSWD)\b\s*[:=]\s*[\"']?)"
            r"([^\s\"'\n,;]{4,})([\"']?)",
            re.IGNORECASE,
        ),
        r"\1[REDACTED]\3",
    ),
)


def redact_secrets(text: str) -> tuple[str, list[str]]:
    """Redact credentials, API keys, and DSN passwords from untrusted log text."""
    if not text:
        return text, []

    redacted = text
    matched_types: list[str] = []
    for rule in _SECRET_RULES:
        updated, count = rule.pattern.subn(rule.replacement, redacted)
        if count > 0:
            redacted = updated
            matched_types.append(rule.name)
    return redacted, matched_types


def redact_log_secrets(text: str) -> str:
    """Convenience wrapper returning only the redacted string."""
    redacted, _ = redact_secrets(text)
    return redacted


def _normalize_for_scan(raw_logs: str) -> str:
    """Normalize invisible obfuscation characters and bound scan window."""
    if len(raw_logs) > MAX_SCAN_CHARS:
        half = MAX_SCAN_CHARS // 2
        bounded = raw_logs[:half] + "\n" + raw_logs[-half:]
    else:
        bounded = raw_logs
    cleaned = _ZERO_WIDTH_RE.sub("", bounded)
    return _HORIZ_WS_RE.sub(" ", cleaned)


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
    if not raw_logs or not isinstance(raw_logs, str):
        return InjectionScanResult(injection_detected=False)

    normalized = _normalize_for_scan(raw_logs)
    matches: list[InjectionMatch] = []
    for rule in _INJECTION_RULES:
        m = rule.pattern.search(normalized)
        if m:
            start = max(0, m.start() - 20)
            end = min(len(normalized), m.end() + 40)
            raw_excerpt = normalized[start:end].replace("\n", " ").strip()[:120]
            safe_excerpt = redact_log_secrets(raw_excerpt)
            matches.append(
                InjectionMatch(pattern_name=rule.name, matched_excerpt=safe_excerpt)
            )

    return InjectionScanResult(
        injection_detected=bool(matches),
        matches=matches,
    )
