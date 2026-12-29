"""
HTML → PageSnapshot extractor.

Produces a dict whose keys EXACTLY mirror the TypeScript `PageSnapshot` type in
frontend/lib/audit/types.ts (camelCase) — this dict is the wire contract between
the Python crawler and the Next.js audit engine. The engine runs all checks and
scoring over these snapshots, so Python only crawls + extracts; it never scores.
"""

from __future__ import annotations

import json
import re
from urllib.parse import urljoin, urlparse

from bs4 import BeautifulSoup
from bs4.element import PreformattedString

_QUESTION = re.compile(r"^(how|what|why|which|who|when|where|can|does|is|are|should|will)\b", re.I)
_STAT = re.compile(r"\b\d+(\.\d+)?\s?(%|percent|million|billion|x)\b", re.I)
_SUMMARY = re.compile(r"(tl;dr|key takeaways|in summary|summary:)", re.I)


def _text(el) -> str:
    return re.sub(r"\s+", " ", el.get_text(" ", strip=True)) if el else ""


# How many words of main text a page's excerpt holds: EXCERPT_WORDS in frontend/lib/llms/crawl.ts.
EXCERPT_WORDS = 400
# What main text leaves out. <header> and <form> stay, as in app.py's _EXCLUDED_TAGS: an article's H1
# sits in one, a whole ASP.NET page in the other.
_CHROME_TAGS = {"script", "style", "iframe", "noembed", "noframes", "noscript", "svg", "template", "title", "nav", "footer", "aside"}
_CHROME_ROLES = {"navigation", "banner", "contentinfo", "complementary", "search"}


def main_text(soup, limit: int = EXCERPT_WORDS) -> str:
    """
    The first `limit` words of what the page is about, without its menus, sidebars and footers: the
    text in its <main> (or role="main"), else in its <article>s, else in the rest of the page. ""
    when there is none.

    frontend/lib/html/page.ts mainText() is this same rule for the built-in crawl. Change them
    together (frontend/lib/llms/__tests__/excerpt.test.ts runs both on the same pages).
    """
    # (left out, in <main>, in an <article>) for each element, worked out once however many strings
    # and levels are inside it.
    known: dict[int, tuple[bool, bool, bool]] = {}

    def place(el) -> tuple[bool, bool, bool]:
        path = []
        while el is not None and id(el) not in known:
            path.append(el)
            el = el.parent
        out, in_main, in_article = known[id(el)] if el is not None else (False, False, False)
        for el in reversed(path):
            role = str(el.get("role") or "").strip().lower()
            out = out or el.name in _CHROME_TAGS or role in _CHROME_ROLES
            in_main = in_main or el.name == "main" or role == "main"
            in_article = in_article or el.name == "article"
            known[id(el)] = (out, in_main, in_article)
        return out, in_main, in_article

    body: list[str] = []
    article: list[str] = []
    main: list[str] = []
    for string in soup.find_all(string=True):
        # Comments, doctypes and the like are strings to BeautifulSoup too.
        if isinstance(string, PreformattedString):
            continue
        out, in_main, in_article = place(string.parent)
        if out:
            continue
        words = string.split()
        for wanted, kept in ((True, body), (in_article, article), (in_main, main)):
            if wanted:
                kept.extend(words[: limit - len(kept)])
        if len(main) >= limit:
            break
    return " ".join(main or article or body)


def _types_from_jsonld(obj):
    out = []
    items = obj if isinstance(obj, list) else [obj]
    for it in items:
        if isinstance(it, dict):
            t = it.get("@type")
            if isinstance(t, list):
                out.extend(str(x) for x in t)
            elif t:
                out.append(str(t))
            if "@graph" in it and isinstance(it["@graph"], list):
                for g in it["@graph"]:
                    out.extend(_types_from_jsonld(g))
    return out


def extract_snapshot(
    url: str,
    html: str,
    status: int,
    headers: dict,
    depth: int,
    in_sitemap: bool,
    load_ms: int,
    domain: str,
    final_url: str | None = None,
    redirect_chain: list[str] | None = None,
    raw_html: str | None = None,
    with_excerpt: bool = False,
) -> dict:
    """Parse a rendered HTML document into a PageSnapshot dict. `with_excerpt` adds `excerpt`, the
    page's main text (main_text): for llms.txt alone, so it stays out of audits and their reports."""
    soup = BeautifulSoup(html or "", "lxml")
    h = {k.lower(): v for k, v in (headers or {}).items()}

    def meta(name, attr="name"):
        el = soup.find("meta", attrs={attr: name})
        return (el.get("content") or "").strip() if el else ""

    title = _text(soup.title) if soup.title else ""
    h1 = [_text(x) for x in soup.find_all("h1") if _text(x)]
    h2 = [_text(x) for x in soup.find_all("h2") if _text(x)]
    h3 = [_text(x) for x in soup.find_all("h3") if _text(x)]
    canonical_el = soup.find("link", rel=lambda v: v and "canonical" in v)
    canonical = (canonical_el.get("href") or "").strip() if canonical_el else ""

    hreflang = []
    for ln in soup.find_all("link", rel=lambda v: v and "alternate" in v):
        if ln.get("hreflang"):
            hreflang.append({"lang": ln.get("hreflang"), "href": ln.get("href", "")})

    body_text = soup.get_text(" ", strip=True)
    word_count = len(body_text.split()) if body_text else 0

    images = [{"src": img.get("src", ""), "alt": img.get("alt")} for img in soup.find_all("img")]

    internal, external = [], []
    for a in soup.find_all("a", href=True):
        href = a["href"]
        if href.startswith(("mailto:", "tel:", "javascript:", "#")):
            continue
        try:
            absu = urljoin(url, href)
        except Exception:
            absu = href
        rel = " ".join(a.get("rel", [])) if a.get("rel") else ""
        nofollow = "nofollow" in rel.lower()
        anchor = _text(a)[:120]
        position = _link_position(a)
        rec = {"href": absu, "anchor": anchor, "nofollow": nofollow, "position": position}
        (internal if domain in urlparse(absu).netloc else external).append(rec)

    json_ld, schema_types = [], []
    for s in soup.find_all("script", attrs={"type": "application/ld+json"}):
        try:
            obj = json.loads(s.string or "")
            json_ld.append(obj)
            schema_types.extend(_types_from_jsonld(obj))
        except Exception:
            pass

    has_main = bool(soup.find(["main", "article"]))
    headings_q = sum(1 for x in (h2 + h3) if _QUESTION.match(x))
    low = (html or "").lower()
    https = url.startswith("https://")
    mixed = https and bool(re.search(r'<(img|script|link)[^>]+(src|href)=["\']http://', html or "", re.I))

    author = meta("author")
    if not author and re.search(r'"@type"\s*:\s*"Person"', html or "", re.I):
        author = "author"

    snap = {
        "url": url,
        "finalUrl": final_url or url,
        "statusCode": status,
        "redirectChain": redirect_chain or [],
        "contentType": h.get("content-type", "text/html"),
        "contentEncoding": h.get("content-encoding"),
        "cacheControl": h.get("cache-control"),
        "xRobotsTag": h.get("x-robots-tag"),
        "lastModified": h.get("last-modified"),
        "hsts": bool(h.get("strict-transport-security")),
        "https": https,
        "mixedContent": mixed,
        "title": title,
        "metaDescription": meta("description"),
        "metaRobots": meta("robots").lower(),
        "canonical": canonical,
        "hreflang": hreflang,
        "lang": (soup.html.get("lang") if soup.html else "") or "",
        "h1": h1,
        "h2": h2,
        "h3": h3,
        "wordCount": word_count,
        "textRatio": min(1.0, len(body_text) / len(html)) if html else 0.0,
        "htmlSize": len(html or ""),
        "loadMs": load_ms,
        "lcp": None,
        "cls": None,
        "images": images,
        "internalLinks": internal,
        "externalLinks": external,
        "jsonLd": json_ld,
        "schemaTypes": sorted(set(schema_types)),
        "hasOpenGraph": bool(soup.find("meta", property=re.compile("^og:"))),
        "hasTwitterCard": bool(soup.find("meta", attrs={"name": re.compile("^twitter:")})),
        "viewport": bool(soup.find("meta", attrs={"name": "viewport"})),
        "doctype": "<!doctype html" in low,
        "charset": _charset(soup),
        "contentOnlyInJs": False,
        "renderedTitleDiff": False,
        "renderedH1Diff": False,
        "renderedCanonicalDiff": False,
        "hasSemanticMain": has_main,
        "questionHeadings": headings_q,
        "hasSummaryBlock": bool(_SUMMARY.search(low)),
        "hasTables": bool(soup.find("table")),
        "hasLists": bool(soup.find(["ul", "ol"])),
        "statsCount": len(_STAT.findall(body_text)),
        "author": author or None,
        "publishedDate": meta("article:published_time", "property") or _jsonld_date(html, "datePublished"),
        "modifiedDate": meta("article:modified_time", "property") or _jsonld_date(html, "dateModified"),
        "crawlDepth": depth,
        "inSitemap": in_sitemap,
    }

    if with_excerpt:
        snap["excerpt"] = main_text(soup)

    # raw-vs-rendered (JS) diff: compare the JS-off HTML to the rendered HTML
    if raw_html is not None:
        raw = BeautifulSoup(raw_html, "lxml")
        raw_title = _text(raw.title) if raw.title else ""
        raw_h1 = [_text(x) for x in raw.find_all("h1") if _text(x)]
        raw_canon_el = raw.find("link", rel=lambda v: v and "canonical" in v)
        raw_canon = (raw_canon_el.get("href") or "").strip() if raw_canon_el else ""
        raw_words = len(raw.get_text(" ", strip=True).split())
        snap["renderedTitleDiff"] = bool(title) and title != raw_title
        snap["renderedH1Diff"] = h1 != raw_h1
        snap["renderedCanonicalDiff"] = canonical != raw_canon
        # >40% of the words only appear after JS runs → content is JS-dependent
        snap["contentOnlyInJs"] = word_count > 0 and raw_words < word_count * 0.6

    return snap


def _link_position(a) -> str:
    for parent in a.parents:
        name = getattr(parent, "name", None)
        if name in ("nav", "header", "footer", "main", "article"):
            return {"nav": "navigation", "header": "header", "footer": "footer"}.get(name, "content")
    return "content"


def _charset(soup) -> str | None:
    m = soup.find("meta", charset=True)
    if m:
        return m.get("charset")
    ct = soup.find("meta", attrs={"http-equiv": re.compile("content-type", re.I)})
    if ct and "charset=" in (ct.get("content") or ""):
        return ct["content"].split("charset=")[-1].strip()
    return None


def _jsonld_date(html: str, key: str):
    m = re.search(r'"' + key + r'"\s*:\s*"([^"]+)"', html or "", re.I)
    return m.group(1) if m else None
