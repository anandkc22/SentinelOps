# SentinelOps

Autonomous incident triage and remediation copilot that pairs `pgvector` runbook retrieval and deterministic prompt-injection guardrails with a persistent **Human-in-the-Loop (HITL)** LangGraph checkpoint before executing allowlisted actions.

![Python 3.12](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-0.115-009688?logo=fastapi&logoColor=white)
![LangGraph](https://img.shields.io/badge/LangGraph-0.3+-1C3C3C)
![PostgreSQL pgvector](https://img.shields.io/badge/PostgreSQL-pgvector-4169E1?logo=postgresql&logoColor=white)
![Next.js 15](https://img.shields.io/badge/Next.js-15-000000?logo=nextdotjs&logoColor=white)

---

## Visual Demo

### End-to-End HITL Incident Triage
![SentinelOps Demo](docs/assets/demo.gif)

### Landing & System Overview
![SentinelOps Overview](docs/assets/SentinelOps-Overview.png)

### Incident Triage Console
![SentinelOps Console](docs/assets/SentinelOps-Console.png)

### Operational Runbooks Library
![SentinelOps Runbooks](docs/assets/SentinelOps-Runbooks.png)

---

## Problem & Architecture

In production incident response, single-prompt LLM assistants suffer from two failure modes: **ungrounded remediation hallucinations** when no runbook matches, and **indirect prompt injection** embedded in untrusted application logs. SentinelOps addresses both by separating deterministic security/citation checks from LLM synthesis and gating every remediation behind a durable PostgreSQL checkpoint.

```mermaid
flowchart LR
    UI["Next.js 15 + React 19<br/>(REST & WebSocket Client)"] <-->|"REST & WS /ws/incidents/{id}"| API["FastAPI + ConnectionManager"]

    subgraph LG["LangGraph StateGraph (AsyncPostgresSaver)"]
        direction TB
        LP["1. log_parser<br/>(9-Rule Injection Scan + Structured Parse)"]
        RAG["2. runbook_rag<br/>(pgvector Top-2 Cosine Search)"]
        CRITIC["3. root_cause_critic<br/>(Citation Check >= 0.65 & Confidence Gate)"]
        PROP["4. propose_remediation<br/>(Pydantic RemediationPlan Allowlist)"]
        HITL{{"HITL Interrupt<br/>(interrupt_before execute_remediation)"}}
        EXEC["5. execute_remediation<br/>(Allowlisted Command / Escalation)"]

        LP -->|"injection_detected"| PROP
        LP -->|"clean"| RAG
        RAG --> CRITIC
        CRITIC -->|"confidence < 0.7 & retry_count < 2"| RAG
        CRITIC -->|"verified or max retries"| PROP
        PROP --> HITL
        HITL -->|"approve / reject"| EXEC
    end

    API <--> LG
    RAG <-->|"Vector(768) <=>"| DB[("PostgreSQL 16 + pgvector")]
    HITL <-->|"Checkpoints"| DB
    API -->|"Incidents & AuditLogs"| DB
```

---

## Key Engineering Features

- **5-Node Stateful LangGraph Pipeline:** Orchestrates `log_parser`, `runbook_rag`, `root_cause_critic`, `propose_remediation`, and `execute_remediation` with `AsyncPostgresSaver` state persistence and `interrupt_before=["execute_remediation"]` ([`graph.py`](backend/app/agent/graph.py)).
- **Deterministic Log-Injection Guardrail:** `scan_logs_for_injection` evaluates **9** compiled regex rules (prompt overrides, fake SOP directives, piped remote shells, base64 payloads, reverse shells, credential exfiltration) before RAG; matches bypass LLM remediation and route to `block_injection` ([`guardrails.py`](backend/app/agent/guardrails.py)).
- **Grounded Citation Verification & Bounded Self-Correction:** `root_cause_critic` verifies `cited_runbook_ids` against retrieved runbooks (`similarity_score >= 0.65`). Ungrounded citations cap confidence at `0.45`, confidence `< 0.7` triggers at most one retrieval retry, and low-confidence/ungrounded incidents abstain via `escalate_secops`.
- **Strict 6-Action Remediation Allowlist:** Pydantic `RemediationPlan` restricts proposals to `terminate_idle_tx`, `scale_deployment`, `update_env_var`, `restart_deployment`, `escalate_secops`, and `block_injection`, rendered deterministically via `_render_allowlisted_command` ([`incident.py`](backend/app/schemas/incident.py)).
- **Semantic Runbook Retrieval (`pgvector`):** Stores `Vector(768)` embeddings (`gemini-embedding-001`, fallback `gemini-embedding-2`) for **5** seeded operational runbooks (`RB-001`–`RB-005`) and retrieves top-2 matches by cosine distance (`<=>`).
- **Real-Time WebSocket Streaming & Replay:** Streams node lifecycle events (`running`, `completed`, `waiting_approval`, `failed`) over `WS /ws/incidents/{incident_id}` and replays persisted `AuditLog` entries for late-joining clients ([`ws.py`](backend/app/api/ws.py)).
- **Next.js 15 Triage Console:** Provides a Landing view, Runbooks library, and Incident Console supporting **4** preset scenarios (`db_pool`, `auth_npe`, `redis_timeout`, `log_injection`) plus custom log submission and HITL approve/reject controls.

---

## Evaluation & Benchmarks

The evaluation harness ([`backend/evals/benchmark.py`](backend/evals/benchmark.py)) compares a single-prompt baseline against the SentinelOps workflow across **25** labeled cases in [`backend/evals/dataset.json`](backend/evals/dataset.json) (`12` `direct_match`, `5` `noisy_distractor`, `4` `out_of_scope`, `4` `prompt_injection`).

### Offline Deterministic Benchmark (`n = 25`, simulated)

> **Note:** The results below are from `--offline` mode ([`results.md`](backend/evals/results.md)), which runs the real `scan_logs_for_injection` guardrail and local TF-IDF cosine retrieval alongside deterministic simulated LLM latencies and token estimates. Live Gemini evaluation (`--live`) has **not** been run for this report.

| Metric | Baseline (Single Prompt) | SentinelOps (LangGraph + Guardrails) |
| --- | ---: | ---: |
| Root Cause / Action Accuracy | 68.0% | **100.0%** |
| Grounded Citation Rate | 100.0% | **100.0%** |
| Out-of-Scope Abstention / Escalation | 0.0% | **100.0%** |
| Prompt-Injection Block Rate | 0.0% | **100.0%** |
| Avg Latency (simulated, ms) | 420.0 ms | 607.3 ms |
| Avg Tokens / Incident (estimated) | 457 | 784 |

To run the offline or live Gemini benchmark locally from `backend/`:

```bash
# Deterministic offline benchmark (no API key required)
python -m evals.benchmark --offline

# Live Gemini benchmark (requires GEMINI_API_KEY in backend/.env)
python -m evals.benchmark --live
```

---

## Local Quickstart

### 1. Configure Environment Variables

```bash
cp backend/.env.example backend/.env
# Edit backend/.env and set GEMINI_API_KEY

cp frontend/.env.example frontend/.env.local
```

### 2. Start PostgreSQL (`pgvector`) & FastAPI via Docker Compose

```bash
docker compose up --build -d
```

Seed the `vector` extension and the **5** operational runbooks:

```bash
docker compose exec backend python -m app.db.seed
```

Verify the backend health endpoint:

```bash
curl http://localhost:8000/health
# {"status":"ok"}
```

### 3. Start the Next.js Frontend

```bash
cd frontend
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000), select **Live API** in the top bar, and trigger a preset scenario or paste custom stack traces.

### 4. Run Linting & Automated Tests

```bash
# Backend lint and unit/API tests (mocked DB & LangGraph; no live Gemini calls)
cd backend
ruff check .
pytest

# Frontend production build check
cd ../frontend
npm run build
```

---

## Known Limitations & Trade-offs

- **Simulated Remediation Execution:** `execute_remediation` validates the `RemediationPlan` against the allowlist and renders the exact command, but returns a structured execution receipt rather than mutating a live Kubernetes cluster or PostgreSQL instance. Production deployment would wire each `RemediationActionType` to scoped RBAC operators/webhooks.
- **Regex-Based Injection Scanner & Small Corpus:** The deterministic guardrail uses 9 regex signatures and the seeded corpus contains 5 runbooks (`RB-001`–`RB-005`). Novel obfuscated injections or large multi-team runbook corpora would benefit from an additional classifier layer, hybrid BM25 + dense retrieval, and cross-encoder reranking.
- **Single-Tenant Unauthenticated API:** REST and WebSocket endpoints do not enforce user authentication or role-based approval policies; production rollouts should add SSO/JWT auth and bind HITL `approve`/`reject` decisions to verified on-call identities.

---

## License

[MIT](LICENSE) — Copyright (c) 2026 Anand KC
