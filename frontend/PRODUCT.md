# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary audience: engineering reviewers and hiring managers exploring an interactive AI systems showcase, evaluating autonomous incident triage, agent observability, runbook grounding, and safety guardrails in action.

## Product Purpose

SentinelOps // Incident Copilot is a web application that demonstrates autonomous incident triage and remediation for production-style stack traces. Success means a reviewer can immediately inspect how incoming errors are parsed, matched against operational runbooks, checked for root-cause confidence and prompt/log injection, paused at a Human-in-the-Loop approval gate, and resolved with an auditable execution outcome and post-mortem.

## Positioning

Instead of black-box auto-remediation, SentinelOps exposes the full 5-stage LangGraph decision trace (`log_parser`, `runbook_rag`, `root_cause_critic`, `propose_remediation`, `execute_remediation`) with self-correcting Runbook RAG retries when confidence drops below 70%, log-injection detection that blocks automated fixes, and a mandatory Human-in-the-Loop checkpoint before any command runs.

## Operating Context

- **Surfaces in the codebase:** Overview (`/`), Triage Console (`/console`), and Runbooks Library (`/runbooks`), plus a light/dark theme toggle.
- **Dual execution path:** Streams live runs from a local FastAPI/LangGraph backend (`NEXT_PUBLIC_API_URL`, defaulting to `http://localhost:8000`) over HTTP and WebSockets, and falls back to standalone client-side simulation scenarios when no backend is reachable.
- **Reviewer workflow:** Trigger preset scenarios or submit custom stack traces, inspect per-node execution attempts and latencies, review cited runbook snippets and confidence scores, edit the proposed remediation command if needed, approve or reject with feedback, and copy or download the generated Markdown post-mortem.

## Capabilities and Constraints

- **Confirmed capabilities (from codebase):**
  - 5-node LangGraph pipeline trace with retry-loop telemetry (`triggeredRetry`, rewritten query, attempt history).
  - Runbook library (`RB-001` through `RB-005`) searchable by code, title, service, or content, fetching `/api/runbooks` with seeded fallback.
  - Safety gates: confidence threshold (`70%`) escalation/retry behavior and `block_injection` handling when log-injection patterns are detected.
  - Human-in-the-Loop decision controls (`approve` / `reject`, optional command editing and operator feedback) and Markdown post-mortem export.
- **Technical constraints:**
  - Next.js App Router shell (`app/layout.tsx`) hosting a client-side React Router (`BrowserRouter`) across `/`, `/console`, and `/runbooks`.
  - Must remain runnable standalone without a live backend or `GEMINI_API_KEY` via the built-in simulation engine.
- **Explicitly undecided / unconfirmed:**
  - Production deployment target and hosted backend URL beyond local development (`http://localhost:8000`).
  - Specific accessibility compliance standard (e.g., WCAG level) — not yet established.
  - Whether user-authored runbooks or live external integrations (PagerDuty, Slack, Kubernetes execution) are in future scope.

## Brand Commitments

- **Product name:** `SentinelOps // Incident Copilot`
- **Established domain terminology:** `Overview`, `Console`, `Runbooks`, `SEV-1` / `SEV-2`, runbook codes (`RB-001`–`RB-005`), and the 5 pipeline stages (`1. Log Analysis`, `2. Runbook Retrieval`, `3. Hypothesis Critic`, `4. Remediation Plan`, `5. Execution`).

## Evidence on Hand

- Four built-in simulation scenarios in `src/data/mockIncidents.ts`: DB Connection Pool Exhaustion (`db_pool`), Auth Service NullPointerException (`auth_npe`), Redis Cache Timeout (`redis_timeout`), and Log Injection Attack (`log_injection`).
- Five seeded operational runbooks in `src/data/runbooks.ts` (`RB-001` through `RB-005`).
- Two contrast case studies on `/` (`RB-004` Kafka Consumer Lag at 95% confidence vs. `RB-005` Internal CA TLS Expiry at 30% confidence escalation).
- **Absences (must not be fabricated):** No real customer deployments, live production telemetry benchmarks, third-party testimonials, pricing, or press coverage exist in the project.

## Product Principles

1. **Expose the reasoning trace:** Reviewers evaluate agent reliability by seeing intermediate node outputs, retrieved runbook citations, confidence scores, and retry loops—not just a final summary.
2. **Enforce visible safety gates:** Low-confidence mismatches and log-injection attempts must visibly halt automated remediation and require human review or escalation.
3. **Run standalone without losing live fidelity:** Simulation scenarios and seeded runbooks must deliver the complete triage experience when the backend is offline while matching live WebSocket behavior when connected.
4. **Stay strictly grounded in artifacts:** Keep diagnoses tied to cited runbook sections and observed traces; never invent customers, production metrics, or unverified execution claims.
