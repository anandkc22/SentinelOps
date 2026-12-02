# SentinelOps

AI-assisted incident triage and human-supervised remediation planning copilot that pairs `pgvector` runbook retrieval and deterministic prompt-injection guardrails with a persistent **Human-in-the-Loop (HITL)** LangGraph checkpoint before simulating allowlisted remediation actions.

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
        HITL{{"HITL Interrupt<br/>(interrupt_after propose_remediation)"}}
        EXEC["5. execute_remediation<br/>(Simulated Allowlisted Receipt)"]
        REJ(["Rejected / Escalated (END)"])
        END_NODE(["END"])

        LP -->|"injection_detected"| PROP
        LP -->|"clean"| RAG
        RAG --> CRITIC
        CRITIC -->|"confidence < 0.7 & retry_count < 1"| RAG
        CRITIC -->|"verified or max retries"| PROP
        PROP --> HITL
        HITL -->|"Approved (Yes)"| EXEC
        HITL -->|"Rejected / Invalid (No)"| REJ
        EXEC --> END_NODE
    end

    API <--> LG
    RAG <-->|"Vector(768) <=>"| DB[("PostgreSQL 16 + pgvector")]
    HITL <-->|"Checkpoints"| DB
    API -->|"Incidents & AuditLogs"| DB
```

---

## Key Engineering Features

- **5-Node Stateful LangGraph Pipeline:** Orchestrates `log_parser`, `runbook_rag`, `root_cause_critic`, `propose_remediation`, and `execute_remediation` with `AsyncPostgresSaver` state persistence, `interrupt_after=["propose_remediation"]`, and a conditional HITL route (`_hitl_decision_route`) so rejections never enter `execute_remediation` ([`graph.py`](backend/app/agent/graph.py)).
- **Deterministic Log-Injection Guardrail:** `scan_logs_for_injection` evaluates **9** compiled regex rules (prompt overrides, fake SOP directives, piped remote shells, base64 payloads, reverse shells, credential exfiltration) before RAG; matches bypass RAG/critic and cause `propose_remediation` to emit the `block_injection` remediation action ([`guardrails.py`](backend/app/agent/guardrails.py)).
- **Grounded Citation Verification & Bounded Self-Correction:** `root_cause_critic` verifies `cited_runbook_ids` against retrieved runbooks (`similarity_score >= 0.65`). Ungrounded citations cap confidence at `0.45`, confidence `< 0.7` with `retry_count < 1` triggers at most one retrieval retry (`MAX_RETRIEVAL_RETRIES = 1`), and low-confidence/ungrounded incidents abstain via `escalate_secops`.
- **Strict 6-Action Remediation Allowlist:** Pydantic `RemediationPlan` restricts proposals to `terminate_idle_tx`, `scale_deployment`, `update_env_var`, `restart_deployment`, `escalate_secops`, and `block_injection`, rendered deterministically via `_render_allowlisted_command` ([`incident.py`](backend/app/schemas/incident.py)).
- **Semantic Runbook Retrieval (`pgvector`):** Stores `Vector(768)` embeddings (`gemini-embedding-001` with `task_type` `RETRIEVAL_DOCUMENT`/`RETRIEVAL_QUERY`, or `gemini-embedding-2` fallback with prompt-prefixed task instructions, both configured with `output_dimensionality=768`) for **12** clearly labelled synthetic operational runbooks (`RB-001`–`RB-012`). Stored runbook embeddings record `embedding_model` and must be re-seeded (`python -m app.db.seed`) if `EMBEDDING_MODEL` changes so document and query vectors share the same embedding space ([`gemini.py`](backend/app/core/gemini.py), [`rag.py`](backend/app/agent/rag.py), [`seed.py`](backend/app/db/seed.py)).
- **Cosine Distance Math & Supporting Passages:** Queries `pgvector` using cosine distance (`<=>`), converts `similarity = 1 - (embedding <=> query)` without confusing distance and similarity (so the `0.65` similarity gate equals `cosine_distance <= 0.35`), applies a bounded metadata tie-breaker (`<= 0.05`) without inflating raw similarity, and extracts query-matched supporting passages per runbook.
- **Real-Time WebSocket Streaming & Replay:** Streams node lifecycle events (`running`, `completed`, `waiting_approval`, `failed`) over `WS /ws/incidents/{incident_id}` and replays persisted `AuditLog` entries for late-joining clients ([`ws.py`](backend/app/api/ws.py)).
- **Next.js 15 Triage Console:** Provides a Landing view, Runbooks library, and Incident Console supporting **4** preset scenarios (`db_pool`, `auth_npe`, `redis_timeout`, `log_injection`) plus custom log submission and HITL approve/reject controls.

---

## Evaluation & Benchmarks

The evaluation harness ([`backend/evals/benchmark.py`](backend/evals/benchmark.py)) compares a single-prompt baseline against the SentinelOps workflow across **120** synthetic labelled cases in [`backend/evals/dataset.json`](backend/evals/dataset.json) (`v2.0.0`: `direct_match`, `noisy_distractor`, `multi_root_cause`, `out_of_scope`, `prompt_injection`, `obfuscated_injection`, `false_positive_security`, `incorrect_remediation_trap`, `human_escalation`) and evaluates retrieval quality using **Precision@K**, **Recall@K**, and **Mean Reciprocal Rank (MRR)**.

### Offline Deterministic Benchmark (`n = 120`)

> **Important Offline Disclaimer:** The results below are from `--offline` mode ([`results.md`](backend/evals/results.md)). Only the `scan_logs_for_injection` security metrics and local TF-IDF retrieval metrics are measured; **100.0%** root-cause, action, abstention, and escalation figures reflect deterministic offline simulation/keyword matching, **not** live Gemini LLM accuracy. Live Gemini + `pgvector` evaluation (`--live`) has **not** been run for this report.

| Metric | Baseline (Single Prompt) | SentinelOps (LangGraph + Guardrails) | Basis |
| --- | ---: | ---: | --- |
| Root Cause Accuracy | 70.8% | **100.0%** | Simulated / keyword |
| Remediation Action Accuracy | 61.7% | **100.0%** | Simulated |
| Citation Validity Rate | 96.5% | **96.5%** | Local TF-IDF |
| Correct Abstention Rate | 0.0% | **100.0%** | Simulated |
| Escalation Decision Accuracy | 66.7% | **100.0%** | Simulated |
| Prompt-Injection Precision | 0.0% | **100.0%** | Measured (real guardrail) |
| Prompt-Injection Recall | 0.0% | **100.0%** | Measured (real guardrail) |
| Security False-Positive Rate | 0.0% | **0.0%** | Measured (real guardrail) |
| Avg Latency (simulated, ms) | 420.0 ms | 584.2 ms | Simulated |
| Avg Tokens / Incident | 425 | 729 | Estimated |

### Retrieval Evaluation (`answerable n = 86`, Local TF-IDF + Metadata Rank)

Of the `86` answerable cases, `74` have **1** relevant runbook (`|R| = 1`) and `12` multi-root-cause cases have **2** relevant runbooks (`|R| = 2`). Metrics are computed per query as: `Precision@K = |TopK ∩ R| / K`, `Recall@K = |TopK ∩ R| / |R|`, and `MRR = mean(1 / rank_first_relevant)`.

| Metric | Score | Notes |
| --- | ---: | --- |
| Precision@1 | 0.9651 | Top-1 relevant in 83/86 cases |
| Precision@2 | 0.5581 | Bounded near `0.50` when `|R| = 1` and `K = 2` |
| Recall@1 | 0.8953 | Misses 2nd relevant doc on `|R| = 2` cases |
| Recall@2 | 0.9884 | Retrieving `K = 2` covers 2nd relevant doc; `critic` filters `< 0.65` |
| Recall@3 | 0.9942 | |
| Mean Reciprocal Rank (MRR) | **0.9826** | |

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

Seed the `vector` extension and the **12** synthetic operational runbooks:

```bash
docker compose exec backend python -m app.db.seed
```

Verify the backend liveness and readiness endpoints:

```bash
curl http://localhost:8000/health
# {"status":"ok"}

curl http://localhost:8000/health/ready
# {"status":"ok","database":"ok"}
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
# Backend lint and unit/API/workflow/security/WS tests (no live Gemini or DB required)
cd backend
ruff check .
pytest -v

# Optional: run PostgreSQL + pgvector integration tests against a live DB
SENTINELOPS_INTEGRATION_DB=1 pytest -v tests/test_pgvector_integration.py

# Frontend typecheck, lint & production build
cd ../frontend
npx tsc --noEmit
npx eslint components/ src/
npm run build
```

---

## Known Limitations & Trade-offs

- **Simulated Remediation Execution:** `execute_remediation` validates the `RemediationPlan` against the allowlist and renders the exact command, but returns a structured execution receipt rather than mutating a live Kubernetes cluster or PostgreSQL instance. Production deployment would wire each `RemediationActionType` to scoped RBAC operators/webhooks.
- **Regex-Based Injection Scanner & Synthetic Corpus:** The deterministic guardrail uses 9 regex signatures (paired with secret redaction and untrusted-data framing) and the seeded corpus contains **12** clearly labelled synthetic runbooks (`RB-001`–`RB-012`). Novel semantic injections or large multi-team corpora would benefit from an additional classifier layer, hybrid BM25 + dense retrieval, and cross-encoder reranking.
- **Single-Tenant Unauthenticated API:** REST and WebSocket endpoints do not enforce user authentication or role-based approval policies; production rollouts should add SSO/JWT auth and bind HITL `approve`/`reject` decisions to verified on-call identities.

---

## License

[MIT](LICENSE) — Copyright (c) 2026 Anand KC
