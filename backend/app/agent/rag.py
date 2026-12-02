"""pgvector runbook retrieval, cosine-distance math, metadata ranking, and passage extraction."""

from __future__ import annotations

import re
from typing import Any

from sqlalchemy import text as sql_text
from sqlalchemy.ext.asyncio import AsyncSession

SIMILARITY_THRESHOLD: float = 0.65
MAX_COSINE_DISTANCE: float = round(1.0 - SIMILARITY_THRESHOLD, 4)

_TOKEN_RE = re.compile(r"[a-z0-9_.-]+")
_HEADING_RE = re.compile(r"^##\s+(.+)$", re.MULTILINE)
_SECTION_PRIORITY: dict[str, float] = {
    "symptoms": 0.25,
    "possible causes": 0.2,
    "diagnostic steps": 0.15,
    "remediation steps": 0.15,
    "remediation conditions": 0.1,
}


def cosine_distance_to_similarity(distance: float) -> float:
    """Convert pgvector cosine distance (<=>, in [0, 2]) to cosine similarity (1 - distance)."""
    sim = 1.0 - float(distance)
    return round(max(-1.0, min(1.0, sim)), 4)


def similarity_to_cosine_distance(similarity: float) -> float:
    """Convert cosine similarity (in [-1, 1]) to pgvector cosine distance (1 - similarity)."""
    dist = 1.0 - float(similarity)
    return round(max(0.0, min(2.0, dist)), 4)


def build_embedding_document(
    title: str,
    service_name: str,
    category: str,
    environment: str,
    content: str,
) -> str:
    """Build a metadata-enriched document string for runbook embedding."""
    return (
        f"Title: {title}\n"
        f"Service: {service_name}\n"
        f"Category: {category}\n"
        f"Environment: {environment}\n\n"
        f"{content}"
    )


def _tokenize(text: str) -> set[str]:
    return {tok for tok in _TOKEN_RE.findall(text.lower()) if len(tok) > 1}


def extract_supporting_passage(
    content: str,
    query: str,
    error_type: str = "",
    max_chars: int = 480,
) -> tuple[str, str]:
    """Select the most query-relevant markdown section and excerpt from a runbook."""
    if not content or not content.strip():
        return "Overview", ""

    matches = list(_HEADING_RE.finditer(content))
    if not matches:
        excerpt = content.strip()
        if len(excerpt) > max_chars:
            excerpt = excerpt[: max_chars - 3].rstrip() + "..."
        return "Overview", excerpt

    sections: list[tuple[str, str]] = []
    for idx, m in enumerate(matches):
        heading = m.group(1).strip()
        start = m.end()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(content)
        body = content[start:end].strip()
        if body:
            sections.append((heading, body))

    if not sections:
        return "Overview", content.strip()[:max_chars]

    query_tokens = _tokenize(f"{query} {error_type}")
    best_heading, best_body = sections[0]
    best_score = -1.0

    for heading, body in sections:
        section_tokens = _tokenize(f"{heading} {body}")
        overlap = len(query_tokens & section_tokens) / max(1, len(query_tokens))
        prior = _SECTION_PRIORITY.get(heading.lower(), 0.0)
        score = overlap + prior * 0.25
        if score > best_score:
            best_score = score
            best_heading = heading
            best_body = body

    if len(best_body) > max_chars:
        lines = best_body.splitlines()
        acc: list[str] = []
        total = 0
        for line in lines:
            if total + len(line) + 1 > max_chars and acc:
                break
            acc.append(line)
            total += len(line) + 1
        excerpt = "\n".join(acc).strip()
        if len(excerpt) < len(best_body):
            excerpt = excerpt.rstrip(".") + " ..."
    else:
        excerpt = best_body

    return best_heading, excerpt


def _normalize_service(value: str | None) -> str:
    if not value:
        return ""
    return re.sub(r"-v\d+(?:\.\d+)*$", "", value.strip().lower())


def compute_metadata_boost(
    rb_service: str,
    rb_category: str,
    rb_env: str,
    *,
    service_name: str | None = None,
    category: str | None = None,
    environment: str | None = None,
) -> float:
    """Compute a small bounded ranking boost (<= 0.05) for metadata alignment.

    This boost is used only for candidate ordering (`rank_score`), never to inflate
    raw `similarity_score` above the 0.65 cosine similarity threshold.
    """
    boost = 0.0
    if service_name:
        q_svc = _normalize_service(service_name)
        r_svc = _normalize_service(rb_service)
        if q_svc and r_svc and (q_svc == r_svc or q_svc in r_svc or r_svc in q_svc):
            boost += 0.03
    if category and rb_category and category.strip().lower() == rb_category.strip().lower():
        boost += 0.015
    if environment and rb_env:
        q_env = environment.strip().lower()
        r_env = rb_env.strip().lower()
        if r_env == "all" or q_env == r_env or (q_env.startswith("prod") and r_env.startswith("prod")):
            boost += 0.005
    return round(boost, 4)


async def retrieve_runbooks(
    session: AsyncSession,
    query_embedding: list[float],
    query_text: str,
    *,
    top_k: int = 2,
    candidate_limit: int = 6,
    service_name: str | None = None,
    category: str | None = None,
    environment: str | None = None,
    error_type: str = "",
    similarity_threshold: float = SIMILARITY_THRESHOLD,
    apply_hard_filters: bool = False,
) -> list[dict[str, Any]]:
    """Retrieve top-k runbooks from pgvector using cosine distance (<=>).

    Uses `1 - (embedding <=> query)` for cosine similarity and preserves raw
    `similarity_score` alongside `cosine_distance` and `meets_threshold`.
    """
    emb_str = str(query_embedding)
    fetch_limit = max(top_k, candidate_limit)

    where_clauses = ["embedding IS NOT NULL"]
    params: dict[str, Any] = {"emb": emb_str, "limit": fetch_limit}

    if apply_hard_filters:
        if service_name:
            where_clauses.append("LOWER(service_name) = LOWER(:service_name)")
            params["service_name"] = service_name.strip()
        if category:
            where_clauses.append("LOWER(category) = LOWER(:category)")
            params["category"] = category.strip()
        if environment:
            where_clauses.append("(LOWER(environment) = LOWER(:environment) OR LOWER(environment) = 'all')")
            params["environment"] = environment.strip()

    def _build_sql(clauses: list[str]) -> str:
        where_sql = " AND ".join(clauses)
        return (
            "SELECT id, title, service_name, category, environment, is_synthetic, content, "
            "(embedding <=> CAST(:emb AS vector)) AS cosine_distance "
            f"FROM runbooks WHERE {where_sql} "
            "ORDER BY embedding <=> CAST(:emb AS vector) ASC LIMIT :limit"
        )

    result = await session.execute(sql_text(_build_sql(where_clauses)), params)
    rows = list(result)

    # Graceful fallback to unfiltered pgvector search if hard metadata filters yield 0 rows
    if not rows and apply_hard_filters and len(where_clauses) > 1:
        result = await session.execute(
            sql_text(_build_sql(["embedding IS NOT NULL"])),
            {"emb": emb_str, "limit": fetch_limit},
        )
        rows = list(result)

    candidates: list[dict[str, Any]] = []
    for r in rows:
        if getattr(r, "cosine_distance", None) is None:
            continue
        distance = round(float(r.cosine_distance), 4)
        similarity = cosine_distance_to_similarity(distance)
        rb_category = getattr(r, "category", "general") or "general"
        rb_env = getattr(r, "environment", "production") or "production"
        rb_synthetic = bool(getattr(r, "is_synthetic", True))

        boost = compute_metadata_boost(
            r.service_name,
            rb_category,
            rb_env,
            service_name=service_name,
            category=category,
            environment=environment,
        )
        section, passage = extract_supporting_passage(
            r.content, query_text, error_type=error_type
        )
        candidates.append(
            {
                "id": f"RB-{r.id:03d}",
                "title": r.title,
                "service_name": r.service_name,
                "category": rb_category,
                "environment": rb_env,
                "is_synthetic": rb_synthetic,
                "content": r.content,
                "section": section,
                "supporting_passage": passage,
                "cosine_distance": distance,
                "similarity_score": similarity,
                "metadata_boost": boost,
                "rank_score": round(similarity + boost, 4),
                "meets_threshold": similarity >= similarity_threshold,
            }
        )

    candidates.sort(key=lambda item: (item["rank_score"], item["similarity_score"]), reverse=True)
    return candidates[:top_k]
