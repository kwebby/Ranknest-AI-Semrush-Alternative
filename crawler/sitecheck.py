"""
Site-level GEO checks: robots.txt AI-bot verdicts + llms.txt validation.
Mirrors the verdict shape the Next.js audit engine expects (SiteSnapshot).
"""

from __future__ import annotations

import re

import httpx

import netguard
import robots
from robots import UA

AI_BOT_DEFS = [
    {"bot": "OAI-SearchBot", "vendor": "OpenAI", "kind": "search", "critical": True},
    {"bot": "ChatGPT-User", "vendor": "OpenAI", "kind": "user", "critical": True},
    {"bot": "GPTBot", "vendor": "OpenAI", "kind": "training", "critical": False},
    {"bot": "PerplexityBot", "vendor": "Perplexity", "kind": "search", "critical": True},
    {"bot": "Perplexity-User", "vendor": "Perplexity", "kind": "user", "critical": True},
    {"bot": "Claude-SearchBot", "vendor": "Anthropic", "kind": "search", "critical": True},
    {"bot": "Claude-User", "vendor": "Anthropic", "kind": "user", "critical": True},
    {"bot": "ClaudeBot", "vendor": "Anthropic", "kind": "training", "critical": False},
    {"bot": "Googlebot", "vendor": "Google", "kind": "search", "critical": True},
    {"bot": "Google-Extended", "vendor": "Google", "kind": "training", "critical": False},
    {"bot": "CCBot", "vendor": "Common Crawl", "kind": "training", "critical": False},
    {"bot": "Bytespider", "vendor": "ByteDance", "kind": "training", "critical": False},
    {"bot": "Amazonbot", "vendor": "Amazon", "kind": "search", "critical": False},
    {"bot": "Applebot-Extended", "vendor": "Apple", "kind": "training", "critical": False},
]


def _judge_ai_bots(robots: str):
    groups: dict[str, list[str]] = {}
    current: list[str] = []
    uas: list[str] = []

    def flush():
        for ua in uas:
            groups.setdefault(ua.lower(), []).extend(current)

    for raw in robots.splitlines():
        line = re.sub(r"#.*$", "", raw).strip()
        if not line:
            continue
        m = re.match(r"^(user-agent|disallow|allow)\s*:\s*(.*)$", line, re.I)
        if not m:
            continue
        key, val = m.group(1).lower(), m.group(2).strip()
        if key == "user-agent":
            if current:
                flush()
                current, uas = [], []
            uas.append(val)
        elif key == "disallow" and val:
            current.append(val)
    if uas:
        flush()

    def blocked(ua: str) -> bool:
        g = groups.get(ua.lower(), groups.get("*"))
        return bool(g) and any(d in ("/", "/*") for d in g)

    return [{**b, "allowed": not blocked(b["bot"])} for b in AI_BOT_DEFS]


async def build_site(domain: str, pages: list[dict], guard: netguard.Listener | None = None) -> dict:
    """`guard`: the netguard listener to go through (the audit job's own), the shared one by default."""
    base = f"https://{domain}"
    robots_txt, llms, llms_full = "", None, None
    guard = guard or await netguard.shared()
    async with httpx.AsyncClient(headers={"User-Agent": UA}, timeout=10, follow_redirects=True, proxy=guard.url) as c:
        robots_txt = await _get(c, f"{base}/robots.txt")
        for name in ("llms.txt", "llms-full.txt"):
            text = None if await robots.keeps_us_out(f"{base}/{name}", guard) else await _get(c, f"{base}/{name}")
            llms, llms_full = (text, llms_full) if name == "llms.txt" else (llms, text)

    ai_bots = _judge_ai_bots(robots_txt) if robots_txt is not None else [{**b, "allowed": True} for b in AI_BOT_DEFS]
    llm_valid = bool(llms) and bool(re.search(r"^﻿?#\s+\S", llms, re.M)) and (">" in llms)

    urls = [p["url"].lower() for p in pages]
    org_schema = any("organization" in t.lower() for p in pages for t in p.get("schemaTypes", []))
    org_sameas = any("sameas" in str(p.get("jsonLd", "")).lower() for p in pages)

    return {
        "domain": domain,
        "robotsFound": robots_txt is not None,
        "aiBots": ai_bots,
        "llmsTxt": {"found": llms is not None, "valid": llm_valid, "fullFound": llms_full is not None},
        "hasAbout": any(re.search(r"/(about|about-us|company)\b", u) for u in urls),
        "hasContact": any(re.search(r"/(contact|contact-us)\b", u) for u in urls),
        "orgSchema": org_schema,
        "orgSameAs": org_sameas,
        "multiLang": any(p.get("hreflang") for p in pages),
    }


async def _get(client: httpx.AsyncClient, url: str):
    try:
        r = await client.get(url)
        return r.text if r.status_code == 200 else None
    except Exception:
        return None
