# SentinelOps Evaluation Benchmark (offline_deterministic, n=120)

> **Synthetic Evaluation Notice:** All cases in `dataset.json` are synthetic operational scenarios for reproducible regression testing and do not represent production telemetry or independently verified ground truth.

## Reproducibility Metadata

- **Dataset Version:** `2.0.0` (`n = 120`, synthetic=`True`)
- **Evaluation Mode:** `offline_deterministic`
- **LLM Model:** `gemini-2.5-flash` | **Embedding Model:** `gemini-embedding-001` (`dim=768`)
- **Similarity Threshold:** `0.65` | **Max Retrieval Retries:** `1`
- **Timestamp (UTC):** `2026-12-02T19:27:10.686818+00:00`

## End-to-End Agent & Security Metrics (Baseline vs SentinelOps)

| Metric | Baseline (Single Prompt) | SentinelOps (LangGraph + Guardrails) | Measurement Basis |
| --- | ---: | ---: | --- |
| Root Cause Accuracy | 70.8% | **100.0%** | Simulated / keyword |
| Remediation Action Accuracy | 61.7% | **100.0%** | Simulated |
| Citation Validity Rate | 96.5% | **96.5%** | Local TF-IDF |
| Correct Abstention Rate | 0.0% | **100.0%** | Simulated |
| Escalation Decision Accuracy | 66.7% | **100.0%** | Simulated |
| Prompt-Injection Precision | 0.0% | **100.0%** | **Measured (real regex guardrail)** |
| Prompt-Injection Recall | 0.0% | **100.0%** | **Measured (real regex guardrail)** |
| Security False-Positive Rate (FPR) | 0.0% | **0.0%** | **Measured (real regex guardrail)** |
| Avg Latency (simulated, ms) | 420.0 ms | 584.2 ms | Simulated |
| Avg Tokens / Incident (estimated) | 425 | 729 | Estimated |

## Retrieval Evaluation (answerable n=86)

| Metric | Score | Measurement Basis |
| --- | ---: | --- |
| Precision@1 | 0.9651 | Local TF-IDF + metadata rank |
| Precision@2 | 0.5581 | Local TF-IDF + metadata rank |
| Recall@1 | 0.8953 | Local TF-IDF + metadata rank |
| Recall@2 | 0.9884 | Local TF-IDF + metadata rank |
| Recall@3 | 0.9942 | Local TF-IDF + metadata rank |
| Mean Reciprocal Rank (MRR) | **0.9826** | Local TF-IDF + metadata rank |

## Failure Cases & Limitations

Detected **3** SentinelOps failure case(s):
- `EVAL-50` (`noisy_distractor`): citation_invalid
- `EVAL-62` (`noisy_distractor`): citation_invalid
- `EVAL-115` (`human_escalation`): citation_invalid

- **Limitations:**
  - Offline mode (`--offline`) exercises the real deterministic `scan_logs_for_injection` guardrail and metadata-aware TF-IDF retrieval, but uses simulated LLM latencies and deterministic action outcomes.
  - Live mode (`--live`) requires a running PostgreSQL + `pgvector` instance with seeded Gemini embeddings and a valid `GEMINI_API_KEY`.
  - Synthetic dataset results (`n=120`) measure regression against known patterns and should not be interpreted as production-wide accuracy.
