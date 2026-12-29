"""Shared configuration and single LLM factory for ClinicSync."""

import os
from pathlib import Path
import time
from typing import Callable, TypeVar

from dotenv import load_dotenv
from langchain_google_genai import ChatGoogleGenerativeAI

_PROJECT_ROOT = Path(__file__).resolve().parents[2]
load_dotenv(_PROJECT_ROOT / ".env")

MODEL_NAME = "gemini-3.1-flash-lite"
MAX_STEPS_PER_TURN = 8
SEED_REFERENCE_DATE = os.getenv("SEED_REFERENCE_DATE", "2026-05-12")

T = TypeVar("T")


def get_llm(temperature: float = 0.0) -> ChatGoogleGenerativeAI:
    """Return the single shared gemini-3.1-flash-lite client configured with the given temperature."""
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    return ChatGoogleGenerativeAI(
        model=MODEL_NAME,
        google_api_key=api_key or None,
        temperature=temperature,
        thinking_level="minimal",
        timeout=45.0,
        max_retries=0,
    )


def invoke_with_backoff(fn: Callable[[], T], max_retries: int = 2, base_delay: float = 2.0) -> T:
    """Execute an LLM call with exponential backoff on HTTP 429, quota, or transient timeout errors."""
    last_err: Exception | None = None
    for attempt in range(max_retries + 1):
        try:
            return fn()
        except Exception as exc:
            last_err = exc
            msg = str(exc).lower()
            err_name = type(exc).__name__.lower()
            is_retryable = (
                "429" in msg
                or "503" in msg
                or "504" in msg
                or "resource_exhausted" in msg
                or "quota" in msg
                or "deadline_exceeded" in msg
                or "unavailable" in msg
                or "timeout" in err_name
                or "timed out" in msg
            )
            if not is_retryable or attempt == max_retries:
                raise
            time.sleep(base_delay * (2**attempt))
    raise last_err  # pragma: no cover
