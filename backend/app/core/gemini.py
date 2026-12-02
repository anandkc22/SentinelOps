"""Shared Gemini client helpers with retry & fallback for free-tier rate limits."""

from __future__ import annotations

import asyncio
import logging
import random
import time
from typing import Any

from google import genai
from google.genai.errors import APIError
from langchain_google_genai import ChatGoogleGenerativeAI

from app.core.config import settings

logger = logging.getLogger(__name__)

_TRANSIENT_CODES = {429, 500, 502, 503, 504}


def _embedding_models() -> tuple[str, ...]:
    models = [settings.EMBEDDING_MODEL, settings.EMBEDDING_FALLBACK_MODEL]
    return tuple(dict.fromkeys(m for m in models if m))


def _chat_models() -> tuple[str, ...]:
    models = [settings.LLM_MODEL, settings.LLM_FALLBACK_MODEL]
    return tuple(dict.fromkeys(m for m in models if m))


def _is_transient_error(exc: Exception) -> bool:
    if isinstance(exc, APIError):
        return getattr(exc, "code", None) in _TRANSIENT_CODES
    msg = str(exc).lower()
    return any(
        token in msg
        for token in ("429", "503", "unavailable", "resource_exhausted", "overloaded", "busy", "rate limit")
    )


def embed_texts_sync(texts: list[str]) -> list[list[float]]:
    """Generate 768-dim embeddings with retry on 429/503 and model fallback."""
    client = genai.Client(api_key=settings.GEMINI_API_KEY)
    last_exc: Exception | None = None

    for model_name in _embedding_models():
        for attempt in range(5):
            try:
                result = client.models.embed_content(
                    model=model_name,
                    contents=texts,
                    config={"output_dimensionality": settings.EMBEDDING_DIM},
                )
                return [list(e.values) for e in result.embeddings]
            except Exception as exc:
                last_exc = exc
                if isinstance(exc, APIError) and getattr(exc, "code", None) == 404:
                    logger.warning("Embedding model %s not found, trying fallback.", model_name)
                    break
                if _is_transient_error(exc) and attempt < 4:
                    delay = (2 ** attempt) + random.uniform(0.2, 0.8)
                    logger.warning(
                        "Gemini embedding busy (%s). Retrying in %.1fs (attempt %d/5)...",
                        exc,
                        delay,
                        attempt + 1,
                    )
                    time.sleep(delay)
                    continue
                raise

    assert last_exc is not None
    raise last_exc


async def embed_texts(texts: list[str]) -> list[list[float]]:
    """Async wrapper for embed_texts_sync."""
    return await asyncio.to_thread(embed_texts_sync, texts)


async def invoke_structured_llm(schema: type[Any], messages: list[Any]) -> Any:
    """Invoke Gemini structured output with retry on 429/503 and Flash-Lite fallback."""
    last_exc: Exception | None = None

    for model_name in _chat_models():
        llm = ChatGoogleGenerativeAI(
            model=model_name,
            google_api_key=settings.GEMINI_API_KEY,
            temperature=0.2,
            max_retries=2,
        ).with_structured_output(schema)

        for attempt in range(4):
            try:
                return await llm.ainvoke(messages)
            except Exception as exc:
                last_exc = exc
                if _is_transient_error(exc) and attempt < 3:
                    delay = (2 ** attempt) + random.uniform(0.3, 1.0)
                    logger.warning(
                        "Gemini %s busy (%s). Retrying in %.1fs (attempt %d/4)...",
                        model_name,
                        exc,
                        delay,
                        attempt + 1,
                    )
                    await asyncio.sleep(delay)
                    continue
                if _is_transient_error(exc):
                    logger.warning("Switching from %s to fallback chat model.", model_name)
                    break
                raise

    assert last_exc is not None
    raise last_exc
