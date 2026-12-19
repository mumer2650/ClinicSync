"""Web search tool with Tavily primary, DuckDuckGo fallback, and local JSON cache."""

import json
import os
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from langchain_core.tools import tool
from pydantic import BaseModel, Field

_PROJECT_ROOT = Path(__file__).resolve().parents[3]
load_dotenv(_PROJECT_ROOT / ".env")

DEFAULT_CACHE_PATH = _PROJECT_ROOT / "backend" / "data" / "web_cache.json"


def _load_cache(cache_path: Path) -> dict[str, Any]:
    if not cache_path.exists():
        return {}
    try:
        return json.loads(cache_path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return {}


def _save_cache(cache_path: Path, data: dict[str, Any]) -> None:
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    cache_path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")


def _search_tavily(query: str, max_results: int = 3) -> list[dict[str, str]]:
    """Run a basic-depth Tavily search."""
    api_key = os.getenv("TAVILY_API_KEY", "").strip()
    if not api_key or api_key == "your_tavily_api_key_here":
        raise RuntimeError("TAVILY_API_KEY is not configured.")

    from langchain_tavily import TavilySearch

    tavily = TavilySearch(max_results=max_results, search_depth="basic")
    raw = tavily.invoke({"query": query})
    items = raw.get("results", []) if isinstance(raw, dict) else (raw if isinstance(raw, list) else [])
    return [
        {
            "title": str(item.get("title", "")),
            "url": str(item.get("url", "")),
            "snippet": str(item.get("content", item.get("snippet", ""))),
        }
        for item in items
        if isinstance(item, dict)
    ]


def _search_duckduckgo(query: str, max_results: int = 3) -> list[dict[str, str]]:
    """Fallback search using DuckDuckGo."""
    from duckduckgo_search import DDGS

    with DDGS() as ddgs:
        raw = list(ddgs.text(query, max_results=max_results))
    return [
        {
            "title": str(item.get("title", "")),
            "url": str(item.get("href", item.get("url", ""))),
            "snippet": str(item.get("body", item.get("snippet", ""))),
        }
        for item in raw
        if isinstance(item, dict)
    ]


def run_web_search(
    query: str,
    max_results: int = 3,
    use_cache: bool = True,
    cache_path: Path | None = None,
) -> dict[str, Any]:
    """Execute web search: local cache -> Tavily (basic) -> DuckDuckGo fallback."""
    normalized_key = query.strip().lower()
    resolved_cache = cache_path or DEFAULT_CACHE_PATH

    if use_cache:
        cache = _load_cache(resolved_cache)
        if normalized_key in cache:
            cached_entry = cache[normalized_key]
            return {
                "query": query,
                "provider": "cache",
                "original_provider": cached_entry.get("provider", "unknown"),
                "results": cached_entry.get("results", []),
            }
    else:
        cache = {}

    provider = "tavily"
    try:
        results = _search_tavily(query, max_results=max_results)
    except Exception as tavily_err:
        provider = "duckduckgo"
        try:
            results = _search_duckduckgo(query, max_results=max_results)
        except Exception as ddg_err:
            return {
                "query": query,
                "provider": "none",
                "error": f"Tavily failed ({tavily_err}); DuckDuckGo failed ({ddg_err})",
                "results": [],
            }

    if use_cache and results:
        cache[normalized_key] = {"provider": provider, "results": results}
        _save_cache(resolved_cache, cache)

    return {
        "query": query,
        "provider": provider,
        "results": results,
    }


class WebSearchInput(BaseModel):
    query: str = Field(description="Health preparation, general guideline, or clinic policy query.")


@tool(args_schema=WebSearchInput)
def web_search(query: str) -> dict[str, Any]:
    """Search external public medical preparation info and guidelines (Tavily primary, DuckDuckGo fallback)."""
    return run_web_search(query=query)
