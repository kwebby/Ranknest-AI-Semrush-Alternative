"""
The RanknestAI crawler: a FastAPI service around crawl4ai that the Next.js app talks to over HTTP
(CRAWL_SERVICE_URL).

Endpoints
  GET  /health                  liveness
  POST /crawl                   single-page crawl (Indexation Report contract)
  POST /extract                 one page's main content as Markdown (KB, Brand Voice, carousels, Flow, AI chat)
  POST /extract_many            the same for up to 25 pages at once, in input order (or streamed)
  POST /audit/crawl             start a whole-site audit crawl → {job_id}
  GET  /audit/crawl/{job_id}    poll job → {status, done, total, pages?, site?}

Every page this file renders goes through ONE headless browser for the whole process (_render):
launching Chromium per request cost a second or two each time, and twenty research pages read
at once meant twenty browsers. At most EXTRACT_CONCURRENCY pages (default 5) render at a time;
the rest wait their turn. A browser that dies (crashed, killed) is started again on the next
request. The audit crawl (crawler.py/jobs.py) keeps its own crawler.

Every address is someone else's to name, so nothing here opens one netguard (netguard.py) refuses:
each endpoint judges the URL it was handed before anything is opened (a refusal is ok false with
"refused: …", never a plain-HTTP retry), and the browser and every httpx client connect only through
netguard's egress proxy, which judges each connection, redirect hops and subresources included.
`allow_host` on a request body is the one host[:port] that may be private (the user's own dev box),
for that request only. A page of a site whose robots.txt names this crawler (robots.py) is refused the same way.

Who may call: the Host header must name this machine (a DNS-rebinding page names its own), and when
SIDECAR_TOKEN is set (the launcher makes one per start and gives the Next server the same as
CRAWL_SERVICE_TOKEN) every endpoint but /health wants it in X-Sidecar-Token.

Run it by hand: ./run.sh (README.md).
"""

from __future__ import annotations

import asyncio
import hmac
import json
import os
import re
import signal
import sys
import threading
import time
from contextlib import asynccontextmanager
from urllib.parse import urlparse, quote_plus, parse_qs

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

import netguard
import robots
from extract import extract_snapshot
from jobs import start_job, get_job
from robots import UA


def _stop_with_parent() -> None:
    """The launcher holds the other end of stdin. When it goes away without stopping this process (a
    crash, a closed terminal), stdin ends, and so does the crawler, with its browser."""
    while sys.stdin.buffer.read(1024):
        pass
    os.kill(os.getpid(), signal.SIGTERM)
    time.sleep(10)
    os._exit(0)


if os.environ.get("SIDECAR_STOP_WITH_PARENT") == "1":
    threading.Thread(target=_stop_with_parent, daemon=True).start()

# ── the shared browser ────────────────────────────────────────────────────────────

# Pages rendering at once across every endpoint here. More than a handful makes each one slower
# rather than the batch faster, and a laptop is running the app at the same time.
RENDER_SLOTS = max(1, int(os.environ.get("EXTRACT_CONCURRENCY", "5") or 5))
# What one page may take in the browser (navigation, overlay removal, Markdown), past crawl4ai's
# own page_timeout: a page that hangs after loading must not hold a slot for ever.
PAGE_BUDGET_S = 45

_crawler = None
_crawler_lock = asyncio.Lock()
_render_slots = asyncio.Semaphore(RENDER_SLOTS)

# What Playwright says when the browser under a shared crawler is gone, rather than the page failing.
_BROWSER_GONE = re.compile(r"(target page, context or browser has been closed|browser has been closed|browser closed|has been disconnected|connection closed|target closed)", re.I)


async def _get_crawler():
    """The process's one crawl4ai crawler, started on first use (a sidecar that only answers
    /health never launches a browser)."""
    global _crawler
    async with _crawler_lock:
        if _crawler is None:
            from crawl4ai import AsyncWebCrawler, BrowserConfig

            guard = await netguard.shared()
            crawler = AsyncWebCrawler(config=BrowserConfig(headless=True, verbose=False, user_agent=robots.browser_ua(), extra_args=guard.browser_args()))
            await crawler.start()
            _crawler = crawler
        return _crawler


async def _drop_crawler(dead) -> None:
    """Forget a crawler whose browser died, so the next request starts a fresh one. Only the one
    that failed: another request may already have replaced it."""
    global _crawler
    async with _crawler_lock:
        if _crawler is dead:
            _crawler = None
    try:
        await dead.close()
    except Exception:
        pass


class Refused(Exception):
    """netguard will not open this address, or the site named us and said no: it is never read some other way either."""


# The end of `error` for such a page: "refused: robots.txt names this crawler". The app knows it by this (lib/http/robots.ts).
NAMED_US = "robots.txt names this crawler"


async def _landed(url: str, final: str | None, allow: str | None = None) -> str | None:
    """Why the page `url` led to may not be handed back, or None. A redirect can end at an address netguard would not open (what
    came back is the refusal then, not a page), or on a site that names us and says no: that one is only known afterwards."""
    if not final or final == url or not final.startswith(("http://", "https://")):
        return None
    # A name and password in the address (http://a:b@site/) don't make it another site: its rules hold, and it is refused either way.
    bare = re.sub(r"^(https?://)[^/?#]*@", r"\1", final, flags=re.I)
    verdict = await netguard.judge(bare, allow)
    if verdict and await robots.keeps_us_out(bare, await netguard.shared()):
        return NAMED_US
    if verdict and bare != final:
        verdict = netguard.Verdict(False, "credentials in the URL")
    return None if verdict else f"it redirected to an address that is not public ({verdict.why})"


async def _render(url: str, config, allow: str | None = None):
    """crawl4ai's reading of `url` on the shared browser, within a render slot and PAGE_BUDGET_S.
    When the browser itself turns out to be gone, it is started again and the page tried once more.
    Refused when netguard will not open `url` (`allow`: the one host that may be private) or its site names us."""
    verdict = await netguard.judge(url, allow)
    if not verdict:
        raise Refused(verdict.why)
    if await robots.keeps_us_out(url, await netguard.shared()):
        raise Refused(NAMED_US)
    for attempt in (0, 1):
        crawler = await _get_crawler()
        try:
            async with _render_slots:
                result = await asyncio.wait_for(crawler.arun(url, config=config), PAGE_BUDGET_S)
        except asyncio.TimeoutError:
            raise
        except Exception as e:
            if attempt == 0 and _BROWSER_GONE.search(str(e)):
                await _drop_crawler(crawler)
                continue
            raise
        if attempt == 0 and not getattr(result, "success", True) and _BROWSER_GONE.search(getattr(result, "error_message", "") or ""):
            await _drop_crawler(crawler)
            continue
        led = await _landed(url, getattr(result, "redirected_url", None), allow)
        if led == NAMED_US:
            raise Refused(led)
        return result
    raise RuntimeError("the browser could not be started")


@asynccontextmanager
async def _lifespan(_app):
    guard = await netguard.shared()  # the egress proxy the browser and every httpx call go through
    yield
    if _crawler is not None:
        try:
            await _crawler.close()
        except Exception:
            pass
    await guard.close()


# ── who may call ──────────────────────────────────────────────────────────────────

# Any web page in any browser on this machine can send a request to 127.0.0.1:8800, and a name it
# controls that resolves to 127.0.0.1 (DNS rebinding) can even read the answer. The per-launch token
# is something neither knows; /health stays open (the app asks it whether a crawler is up at all).
_TOKEN = os.environ.get("SIDECAR_TOKEN") or ""
# Host names a sidecar run on another machine answers to (comma-separated host:port, lower case).
# This machine's own names for the port it listens on are always accepted.
_EXTRA_HOSTS = {h.strip().lower() for h in (os.environ.get("SIDECAR_ALLOWED_HOSTS") or "").split(",") if h.strip()}


def _header(scope, name: bytes) -> str:
    for key, value in scope.get("headers") or []:
        if key == name:
            return value.decode("latin1").strip()
    return ""


def _token_ok(scope) -> bool:
    return not _TOKEN or hmac.compare_digest(_header(scope, b"x-sidecar-token").encode(), _TOKEN.encode())


class _CallerCheck:
    """Host header and token, before any endpoint runs. Plain ASGI: an HTTP middleware would sit in
    /extract_many's NDJSON stream and between it and the client's disconnect."""

    def __init__(self, inner):
        self.inner = inner

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            port = (scope.get("server") or ("", 0))[1]
            host = _header(scope, b"host").lower()
            if host not in {f"127.0.0.1:{port}", f"localhost:{port}", f"[::1]:{port}"} | _EXTRA_HOSTS:
                await JSONResponse({"detail": "host not allowed"}, status_code=403)(scope, receive, send)
                return
            if scope.get("path") != "/health" and not _token_ok(scope):
                await JSONResponse({"detail": "missing or wrong X-Sidecar-Token"}, status_code=401)(scope, receive, send)
                return
        await self.inner(scope, receive, send)


app = FastAPI(title="RanknestAI crawler", version="1.1", lifespan=_lifespan)
app.add_middleware(_CallerCheck)


# What this sidecar does that an older one did not, so the app asks /health instead of guessing (an
# older sidecar ignores a request field it does not know, and simply answers without it):
#   crawl-html  /crawl hands back the page's rendered document when asked ({"html": true})
#   robots      /audit/crawl obeys robots.txt unless `respect_robots` is false, and says in `robots` what it left out
FEATURES = ["crawl-html", "robots"]


@app.get("/health")
def health(request: Request):
    # `auth`: whether the token this request carries (if any) is the one this sidecar wants. The
    # launcher restarts a crawler it finds running that does not take its token (a leftover from an
    # earlier launch would refuse every call).
    return {"ok": True, "auth": _token_ok(request.scope), "features": FEATURES}


class CrawlBody(BaseModel):
    url: str
    # ONE host[:port] (as the app's URL.host spells it) that may be private: the user's own property
    # on their own machine. For this request only.
    allow_host: str | None = None
    # /crawl only: also hand back the rendered document (see crawl_one). /extract ignores it.
    html: bool = False


# The rendered document /crawl hands back at most: an internal-link crawl needs the page's links, and
# they come long before this.
_RENDERED_HTML_MAX = 4 * 1024 * 1024


def _crawl_refused(url: str, why: str, with_html: bool = False) -> dict:
    """/crawl's shape for an address netguard refused (with an empty document when one was asked
    for, so the caller knows this sidecar answered and does not read the page itself)."""
    if with_html:
        return {**_crawl_refused(url, why), "html": "", "finalStatusCode": 0, "renderer": ""}
    return {
        "statusCode": 0,
        "ok": False,
        "finalUrl": url,
        "title": "",
        "metaDescription": "",
        "h1": "",
        "canonical": "",
        "robotsMeta": "",
        "hasNoindex": False,
        "wordCount": 0,
        "excerpt": "",
        "error": f"refused: {why}",
    }


@app.post("/crawl")
async def crawl_one(body: CrawlBody):
    """Single-page crawl for the Indexation Report — returns the CrawlResult shape.

    With `html: true` (the internal-link map) the answer also carries the rendered document, its
    final status after redirects (`statusCode` stays the first response's, as the Indexation Report
    has always read it) and which reader produced it. The render is this endpoint's plain one — no
    overlay removal, no chrome excluded — so menus and footers are in the document with their links,
    including links a script put there. An empty render is then read plainly, and a page that
    redirected somewhere netguard would not open is a refusal, as on /extract."""
    url = body.url
    html, status, headers, final = "", 0, {}, url
    final_status, renderer, render_failed = 0, "crawl4ai", False
    guard = await netguard.shared()
    with guard.allowing(body.allow_host):
        try:
            from crawl4ai import CrawlerRunConfig, CacheMode

            r = await _render(url, CrawlerRunConfig(verbose=False, cache_mode=CacheMode.BYPASS, page_timeout=20000), body.allow_host)
            html = getattr(r, "html", "") or ""
            status = getattr(r, "status_code", 0) or 0
            headers = getattr(r, "response_headers", {}) or {}
            final = getattr(r, "redirected_url", None) or getattr(r, "url", url)
            final_status = getattr(r, "redirected_status_code", None) or status
        except Refused as e:
            return _crawl_refused(url, str(e), body.html)
        except Exception:
            render_failed = True
        if render_failed or (body.html and not html.strip()):
            renderer = "http"
            try:
                async with httpx.AsyncClient(headers={"User-Agent": UA}, timeout=15, follow_redirects=True, proxy=guard.url) as cl:
                    resp = await cl.get(url)
                    html, status, headers, final = resp.text, resp.status_code, dict(resp.headers), str(resp.url)
                    final_status = status
            except Exception as e:
                if not body.html:
                    raise
                # Nothing answered: the caller's answer is "could not be fetched", not a second try.
                return {**_crawl_refused(url, "", True), "error": _short_error(e), "renderer": renderer}
        led = await _landed(url, str(final), body.allow_host)
    if led and (body.html or led == NAMED_US):
        return _crawl_refused(url, led, body.html)

    domain = urlparse(url).netloc.replace("www.", "")
    snap = extract_snapshot(url, html, status, headers, 0, False, 0, domain, final_url=final)
    excerpt = " ".join((snap["title"] + " " + " ".join(snap["h1"])).split())  # light excerpt
    if body.html:
        extra = {"html": html[:_RENDERED_HTML_MAX], "finalStatusCode": final_status, "renderer": renderer}
    else:
        extra = {}
    return {
        "statusCode": snap["statusCode"],
        "ok": 200 <= snap["statusCode"] < 300,
        "finalUrl": snap["finalUrl"],
        "title": snap["title"],
        "metaDescription": snap["metaDescription"],
        "h1": snap["h1"][0] if snap["h1"] else "",
        "canonical": snap["canonical"],
        "robotsMeta": snap["metaRobots"],
        "hasNoindex": "noindex" in snap["metaRobots"],
        "wordCount": snap["wordCount"],
        "excerpt": excerpt[:600],
        **extra,
    }


def _html_to_markdown(html: str) -> str:
    """Boilerplate-stripped HTML → simple Markdown (headings + paragraphs/lists).
    Fallback when crawl4ai's own markdown isn't available. <header> and <form> stay, as in
    _EXCLUDED_TAGS: an article's H1 sits in one, a whole ASP.NET page in the other."""
    from bs4 import BeautifulSoup

    soup = BeautifulSoup(html or "", "lxml")
    for tag in soup(["script", "style", "nav", "footer", "aside", "noscript", "svg"]):
        tag.decompose()
    root = soup.select_one("main, article") or soup.body or soup
    out: list[str] = []
    for el in root.find_all(["h1", "h2", "h3", "h4", "p", "li", "blockquote", "pre"]):
        text = el.get_text(" ", strip=True)
        if not text:
            continue
        name = el.name
        if name in ("h1", "h2", "h3", "h4"):
            out.append("\n" + "#" * int(name[1]) + " " + text)
        elif name == "li":
            out.append("- " + text)
        else:
            out.append(text)
    md = "\n\n".join(out)
    return md.strip()


# ── main-content extraction (/extract, /extract_many) ─────────────────────────────

# Page chrome that is never the content: dropped before Markdown is made, so even the raw
# Markdown below is free of menus, footers and sidebars. Not <header> (an article's H1 and byline
# often sit in one) and not <form> (ASP.NET wraps the whole page in <form id="aspnetForm">): a site
# header or a sign-up form is left to the pruning filter.
_EXCLUDED_TAGS = ["nav", "footer", "aside", "noscript"]
# The same chrome marked up with ARIA roles instead of tags, and the cookie banners of the consent
# tools sites actually run, by their own ids and classes. Never a substring of "cookie" or "consent":
# a WordPress post filed under Cookies (class category-cookies), Cookie Notice's body classes
# (cookies-set cookies-accepted) and <html class="cookie-consent-given"> are the whole page.
_EXCLUDED_SELECTOR = ", ".join(
    [
        "[role=navigation]",
        "[role=banner]",
        "[role=contentinfo]",
        "[role=complementary]",
        "[role=search]",
        # OneTrust, Cookiebot, Osano / Cookie Consent, Cookie Notice, CookieLawInfo, Complianz,
        # CookieYes, Usercentrics, Quantcast, Didomi, TrustArc, iubenda, Borlabs, Termly, Moove
        "#onetrust-consent-sdk",
        "#onetrust-banner-sdk",
        "#onetrust-pc-sdk",
        "#CybotCookiebotDialog",
        "#CybotCookiebotDialogBodyUnderlay",
        ".cc-window",
        ".cc-banner",
        ".cc-revoke",
        "#cookie-notice",
        "#cookie-law-info-bar",
        "#cmplz-cookiebanner-container",
        ".cmplz-cookiebanner",
        ".cky-consent-container",
        ".cky-overlay",
        "#usercentrics-root",
        "#usercentrics-cmp-ui",
        "#qc-cmp2-container",
        "#didomi-host",
        "#truste-consent-track",
        "#consent_blackbar",
        "#iubenda-cs-banner",
        "#BorlabsCookieBox",
        "#termly-code-snippet-support",
        "#moove_gdpr_cookie_info_bar",
        # the hand-rolled ones, by the exact names they are usually given
        "#cookie-banner",
        ".cookie-banner",
        "#cookie-consent",
        "#cookieConsent",
    ]
)
# The exclusions, or crawl4ai's overlay removal (which drops any visible element whose class merely
# contains "cookie-consent", "modal" or "popup", the <html> element included), can take the article
# itself. A page with more than _THIN_PAGE_WORDS words to see whose main content came out under
# _THIN_SHARE of them, or as crawl4ai's own error text, is read once more with neither.
_THIN_PAGE_WORDS = 200
_THIN_SHARE = 0.15
# What a page read may be. A PDF, an image or a download came back "ok" with an empty or garbled
# article; it is answered ok false instead.
_TEXT_TYPES = ("text/html", "application/xhtml+xml", "text/plain")
# Bytes of a page the plain-HTTP fallback reads at most (the browser read has PAGE_BUDGET_S).
_PLAIN_MAX_BYTES = 5 * 1024 * 1024
# The words a reader sees, counted in the page just before overlay removal runs: afterwards the page's
# own HTML no longer shows what it took.
_SEEN_WORDS_JS = "return ((document.body && document.body.innerText) || '').split(/\\s+/).filter(Boolean).length;"
# Fit Markdown thinner than this, from a page whose raw Markdown is more than twice as long, means
# the content filter cut the article itself (short paragraphs, a table-heavy page): the raw one wins.
_THIN_FIT_WORDS = 120
# Markdown handed back per page; the app keeps far less.
_MARKDOWN_MAX = 200_000
# /extract_many takes at most this many URLs per request.
_MANY_MAX = 25


def _words(text: str) -> int:
    return len((text or "").split())


def _extract_config(trimmed: bool = True):
    """Main content only: crawl4ai's pruning filter scores each block by text and link density and
    keeps the article (fit Markdown); headings are kept whatever their length, so "FAQ" or "Pricing"
    survive the filter's minimum word count. Overlays (fixed popups, banners) are removed in the page
    before it is read. `trimmed=False`: no exclusions and no overlay removal, for a page they emptied
    (see _THIN_SHARE). Built per call: nothing here is shared between concurrent pages."""
    from crawl4ai import CacheMode, CrawlerRunConfig, DefaultMarkdownGenerator, PruningContentFilter

    content_filter = PruningContentFilter(
        threshold=0.48,
        threshold_type="fixed",
        min_word_threshold=3,
        preserve_tags=["h1", "h2", "h3", "h4"],
    )
    # The filter itself drops every <header> and <form> outright, whatever is in them (see
    # _EXCLUDED_TAGS for why that loses articles): they are scored like any other block instead.
    content_filter.excluded_tags = set(getattr(content_filter, "excluded_tags", ())) - {"header", "form"}
    return CrawlerRunConfig(
        cache_mode=CacheMode.BYPASS,
        page_timeout=25000,
        markdown_generator=DefaultMarkdownGenerator(content_filter=content_filter),
        excluded_tags=_EXCLUDED_TAGS if trimmed else [],
        excluded_selector=_EXCLUDED_SELECTOR if trimmed else None,
        remove_overlay_elements=trimmed,
        js_code=[_SEEN_WORDS_JS] if trimmed else None,
        verbose=False,
    )


# A line that is nothing but a link (a bullet allowed), and one that is only table pipes: what a
# "related posts" list or a pipe-separated menu leaves behind when no tag marks it as chrome.
_LINK_LINE = re.compile(r"^\s*(?:[-*+]\s+)?\[[^\]]*\]\([^)]*\)\s*$")
_PIPE_LINE = re.compile(r"^[\s|]+$")


def _drop_link_runs(md: str) -> str:
    """Remove runs of three or more link-only lines (blank lines between them included) and lines
    of bare table pipes. Article prose links inside sentences; a stack of bare links is navigation
    the content filter let through, and it only adds noise to research and the knowledge base."""
    lines = md.splitlines()
    keep = [not _PIPE_LINE.match(line) for line in lines]
    i = 0
    while i < len(lines):
        if not _LINK_LINE.match(lines[i]):
            i += 1
            continue
        run, j = [], i
        while j < len(lines) and (_LINK_LINE.match(lines[j]) or not lines[j].strip()):
            if lines[j].strip():
                run.append(j)
            j += 1
        if len(run) >= 3:
            for k in run:
                keep[k] = False
        i = j
    return "\n".join(line for line, k in zip(lines, keep) if k).strip()


def _pick_markdown(mdobj) -> tuple[str, str]:
    """(markdown, which one): fit Markdown, or the raw one when fit came out too thin."""
    fit = _drop_link_runs(getattr(mdobj, "fit_markdown", None) or "")
    raw = _drop_link_runs(getattr(mdobj, "raw_markdown", None) or "")
    fit_words, raw_words = _words(fit), _words(raw)
    if fit.strip() and (fit_words >= _THIN_FIT_WORDS or raw_words <= 2 * fit_words):
        return fit, "fit"
    if raw.strip():
        return raw, "raw"
    return "", ""


def _short_error(err) -> str:
    """One line out of a crawl4ai or httpx failure (crawl4ai's carry a code listing)."""
    text = str(err or "") or err.__class__.__name__
    net = re.search(r"net::ERR_[A-Z_]+", text)
    if net:
        return net.group(0)
    first = next((line.strip() for line in text.splitlines() if line.strip()), "")
    return (first or "failed")[:300]


def _failed(url: str, err, renderer: str = "crawl4ai") -> dict:
    """A page that could not be read at all: the /extract shape with ok false and why."""
    return {
        "url": url,
        "statusCode": 0,
        "ok": False,
        "title": "",
        "markdown": "",
        "wordCount": 0,
        "pageWordCount": 0,
        "etag": None,
        "lastModified": None,
        "hasNoindex": False,
        "renderer": renderer,
        "markdownSource": "",
        "error": _short_error(err),
    }


def _content_type(headers) -> str:
    raw = next((str(v) for k, v in (headers or {}).items() if str(k).lower() == "content-type"), "")
    return raw.split(";", 1)[0].strip().lower()


def _not_text(headers) -> str | None:
    """The response's content type when it is not one read as a page (none given counts as HTML)."""
    ctype = _content_type(headers)
    return ctype if ctype and ctype not in _TEXT_TYPES else None


def _c4a_error(md: str) -> bool:
    """crawl4ai's own "Crawl4AI Error: …" text, which it hands back AS the page's Markdown when its
    HTML parser gave up (an emptied document, for one)."""
    return (md or "").lstrip().startswith("Crawl4AI Error:")


def _visible_words(html: str) -> int:
    """Words a reader sees on the page: its text without scripts, styles and templates."""
    from bs4 import BeautifulSoup

    soup = BeautifulSoup(html or "", "lxml")
    for tag in soup(["script", "style", "noscript", "template", "svg"]):
        tag.decompose()
    return _words(soup.get_text(" "))


def _seen_words(result) -> int | None:
    """What _SEEN_WORDS_JS counted, when it ran."""
    try:
        n = ((getattr(result, "js_execution_result", None) or {}).get("results") or [None])[0]
    except Exception:
        return None
    return int(n) if isinstance(n, (int, float)) and not isinstance(n, bool) else None


async def _browser_read(url: str, config, allow: str | None) -> dict:
    """crawl4ai's reading of `url`: html, status, headers, final, md, source, seen (words before
    overlay removal) and error. Refused propagates; any other failure is an empty html and why."""
    page = {"html": "", "status": 0, "headers": {}, "final": url, "md": "", "source": "", "seen": None, "error": None}
    try:
        r = await _render(url, config, allow)
    except Refused:
        raise
    except Exception as e:
        page["error"] = e
        return page
    html = getattr(r, "html", "") or ""
    page.update(
        html=html,
        # crawl4ai reports the FIRST response's status (a 301 for a redirected page) and the final
        # one separately: the page read is the final one.
        status=getattr(r, "redirected_status_code", None) or getattr(r, "status_code", 0) or 0,
        headers=getattr(r, "response_headers", {}) or {},
        final=getattr(r, "redirected_url", None) or getattr(r, "url", url) or url,
        seen=_seen_words(r),
    )
    mdobj = getattr(r, "markdown", None)
    if mdobj is not None and html.strip():
        page["md"], page["source"] = _pick_markdown(mdobj)
    if not html.strip():
        page["error"] = getattr(r, "error_message", None) or "no document"
    return page


def _lost_its_article(page: dict) -> bool:
    """A 2xx HTML page whose main content came out as crawl4ai's error text, or under _THIN_SHARE of
    the words on it (see _THIN_PAGE_WORDS)."""
    if not page["html"].strip() or _not_text(page["headers"]) or (page["status"] and not 200 <= page["status"] < 300):
        return False
    if _c4a_error(page["md"]):
        return True
    seen = page["seen"] if page["seen"] is not None else _visible_words(page["html"])
    return seen > _THIN_PAGE_WORDS and _words(page["md"]) < _THIN_SHARE * seen


async def _plain_read(url: str, guard) -> tuple | str:
    """A plain GET through netguard (every redirect hop judged as it connects), at most
    _PLAIN_MAX_BYTES of it: (html, status, headers, final), or the content type when it is not text."""
    async with httpx.AsyncClient(headers={"User-Agent": UA}, timeout=20, follow_redirects=True, proxy=guard.url) as cl:
        async with cl.stream("GET", url) as resp:
            ctype = _not_text(resp.headers)
            if ctype:
                return ctype
            body = bytearray()
            async for chunk in resp.aiter_bytes():
                body += chunk
                if len(body) >= _PLAIN_MAX_BYTES:
                    break
            text = bytes(body[:_PLAIN_MAX_BYTES]).decode(resp.encoding or "utf-8", errors="replace")
            return text, resp.status_code, dict(resp.headers), str(resp.url)


async def _extract_one(url: str, allow: str | None = None) -> dict:
    """One page's main content. The browser first (it runs the page's scripts); a plain HTTP GET
    only when the browser got no usable document (a crash, a refused navigation, crawl4ai's own error
    text). `renderer` says which one read it, so the app can tell a rendered page from a fallback.
    An address netguard refuses is not read by either: ok false, "refused: …"."""
    guard = await netguard.shared()
    with guard.allowing(allow):
        try:
            page = await _browser_read(url, _extract_config(), allow)
            if _lost_its_article(page):
                again = await _browser_read(url, _extract_config(trimmed=False), allow)
                if again["html"].strip() and not _c4a_error(again["md"]) and (_c4a_error(page["md"]) or _words(again["md"]) > _words(page["md"])):
                    page = again
        except Refused as e:
            return _failed(url, f"refused: {e}")
        renderer = "crawl4ai"
        ctype = _not_text(page["headers"]) if page["html"].strip() else None
        if ctype:
            return _failed(url, f"unsupported content type: {ctype}")
        if _c4a_error(page["md"]):
            # Never handed back as the article: the page is read plainly instead.
            page.update(html="", md="", source="", error=page["md"].strip())
        if not page["html"].strip():
            renderer = "http"
            try:
                plain = await _plain_read(url, guard)
            except Exception as e:
                error = page["error"]
                return _failed(url, e if not error else f"{_short_error(error)}; {_short_error(e)}", renderer)
            if isinstance(plain, str):
                return _failed(url, f"unsupported content type: {plain}", renderer)
            page["html"], page["status"], page["headers"], page["final"] = plain
            page.update(md="", source="", seen=None, error=None)
        led = await _landed(url, page["final"], allow)
    if led:
        return _failed(url, f"refused: {led}", renderer)
    html, status, headers, final, md, source = page["html"], page["status"], page["headers"], page["final"], page["md"], page["source"]
    if not md.strip():
        md, source = _html_to_markdown(html), "html"
    domain = urlparse(url).netloc.replace("www.", "")
    snap = extract_snapshot(url, html, status, headers, 0, False, 0, domain, final_url=final)
    hl = {k.lower(): v for k, v in (headers or {}).items()}
    md = (md or "")[:_MARKDOWN_MAX]
    return {
        "url": snap["finalUrl"],
        "statusCode": snap["statusCode"],
        "ok": 200 <= snap["statusCode"] < 300,
        "title": snap["title"],
        "markdown": md,
        # Words of the Markdown handed back (the article), and of the whole page as a reader sees it
        # (before overlays were removed, when the browser read it): the app's own thin-result check.
        "wordCount": _words(md),
        "pageWordCount": page["seen"] if page["seen"] is not None else _visible_words(html),
        "etag": hl.get("etag"),
        "lastModified": hl.get("last-modified"),
        "hasNoindex": "noindex" in snap["metaRobots"],
        "renderer": renderer,
        "markdownSource": source,
        "error": None,
    }


@app.post("/extract")
async def extract(body: CrawlBody):
    """Main-content extraction for RAG and research: Markdown + title + caching headers, and which
    reader produced it. A page that could not be read at all answers ok false with `error`."""
    try:
        return await _extract_one(body.url, body.allow_host)
    except Exception as e:
        return _failed(body.url, e)


class ManyBody(BaseModel):
    urls: list[str] = Field(default_factory=list, max_length=_MANY_MAX)
    # NDJSON, one line per page as it finishes ({"index": i, ...the /extract shape}), for a caller
    # that shows progress; a closed connection stops the pages still waiting.
    stream: bool = False
    # As on /extract: the one host[:port] that may be private, for this batch only.
    allow_host: str | None = None


@app.post("/extract_many")
async def extract_many(body: ManyBody):
    """/extract for up to 25 URLs: {results: [...]} in input order, each shaped like /extract. One bad
    page is that item's ok false + error, never the batch's failure. Pages render on the shared
    browser, RENDER_SLOTS at a time, each within the same per-page budget as /extract. A URL listed
    twice is read once, and every copy gets that reading."""
    urls = [str(u) for u in body.urls]
    copies: dict[str, list[int]] = {}
    for i, url in enumerate(urls):
        copies.setdefault(url, []).append(i)

    async def one(url: str):
        try:
            return url, await _extract_one(url, body.allow_host)
        except Exception as e:
            return url, _failed(url, e)

    tasks = [asyncio.create_task(one(url)) for url in copies]

    if body.stream:

        async def lines():
            try:
                for next_done in asyncio.as_completed(tasks):
                    url, item = await next_done
                    for i in copies[url]:
                        yield json.dumps({"index": i, **item}) + "\n"
            finally:
                for t in tasks:
                    t.cancel()

        return StreamingResponse(lines(), media_type="application/x-ndjson")

    try:
        done = dict(await asyncio.gather(*tasks))
    finally:
        for t in tasks:
            t.cancel()
    return {"results": [done[url] for url in urls]}


_BRAND_PROBE_JS = """
(() => {
  try {
    const sels = ['body','h1','h2','h3','p','a','button','header','nav','.btn','.button','[class*=card]','[class*=Card]','input'];
    const data = {};
    for (const sel of sels) {
      let el; try { el = document.querySelector(sel); } catch(e) { continue; }
      if (!el) continue;
      const s = getComputedStyle(el);
      data[sel] = { color:s.color, background:s.backgroundColor, font:s.fontFamily, weight:s.fontWeight, size:s.fontSize, radius:s.borderRadius, shadow:s.boxShadow, letterSpacing:s.letterSpacing, lineHeight:s.lineHeight };
    }
    const colors = {};
    let i = 0;
    for (const el of document.querySelectorAll('body *')) {
      if (i++ > 4000) break;
      const s = getComputedStyle(el);
      for (const c of [s.color, s.backgroundColor]) {
        if (c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') colors[c] = (colors[c]||0)+1;
      }
    }
    const meta = document.createElement('meta');
    meta.id = '__brandprobe';
    meta.setAttribute('content', JSON.stringify({computed:data, colors:colors}));
    document.head.appendChild(meta);
  } catch(e) {}
})();
"""


async def _fetch_css(hrefs: list[str], guard) -> list[str]:
    """The stylesheets a page links (any host it names): through netguard like everything else."""
    out: list[str] = []
    if not hrefs:
        return out
    async with httpx.AsyncClient(headers={"User-Agent": UA}, timeout=8, follow_redirects=True, proxy=guard.url) as cl:
        for href in hrefs[:6]:
            try:
                r = await cl.get(href)
                if r.status_code == 200 and "css" in r.headers.get("content-type", "css"):
                    out.append(r.text[:400000])
                elif r.status_code == 200:
                    out.append(r.text[:400000])
            except Exception:
                continue
    return out


@app.post("/brand/extract")
async def brand_extract(body: CrawlBody):
    """Extract brand visual signals from a URL: screenshot, computed styles, palette,
    fonts, logo/favicon/og candidates — for Brand Voice. crawl4ai (real browser)
    runs an in-page getComputedStyle probe; httpx fetches the linked CSS for tokens."""
    from brand import extract_assets, build_brand

    url = body.url
    html, status, final, shot = "", 0, url, None
    guard = await netguard.shared()
    with guard.allowing(body.allow_host):
        try:
            from crawl4ai import CrawlerRunConfig, CacheMode

            r = await _render(
                url,
                CrawlerRunConfig(
                    verbose=False,
                    cache_mode=CacheMode.BYPASS,
                    page_timeout=35000,
                    screenshot=True,
                    js_code=[_BRAND_PROBE_JS],
                    delay_before_return_html=1.2,
                ),
                body.allow_host,
            )
            html = getattr(r, "html", "") or ""
            status = getattr(r, "status_code", 0) or 0
            final = getattr(r, "redirected_url", None) or getattr(r, "url", url)
            shot = getattr(r, "screenshot", None)  # base64 PNG (no data: prefix)
            source = "sidecar"
        except Refused as e:
            return {"url": url, "finalUrl": url, "statusCode": 0, "ok": False, "source": "refused", "error": f"refused: {e}"}
        except Exception:
            async with httpx.AsyncClient(headers={"User-Agent": UA}, timeout=20, follow_redirects=True, proxy=guard.url) as cl:
                resp = await cl.get(url)
                html, status, final = resp.text, resp.status_code, str(resp.url)
            shot, source = None, "fallback"
            led = await _landed(url, final, body.allow_host)
            if led:
                return {"url": url, "finalUrl": url, "statusCode": 0, "ok": False, "source": "refused", "error": f"refused: {led}"}

        base = final or url
        assets = extract_assets(html, base)
        css_texts = await _fetch_css(assets["stylesheetHrefs"] + assets["googleFonts"], guard)
    result = build_brand(url, base, html, shot, css_texts, status)
    result["source"] = source
    if source == "fallback":
        result["note"] = "headless browser unavailable — static parse only (no screenshot)"
    return result


class SearchBody(BaseModel):
    query: str
    max: int = 6


def _parse_ddg(html: str, limit: int) -> list[dict]:
    """Parse DuckDuckGo HTML results → [{title, url, snippet}]."""
    from bs4 import BeautifulSoup

    soup = BeautifulSoup(html, "lxml")
    out: list[dict] = []
    for res in soup.select("div.result"):
        a = res.select_one("a.result__a")
        if not a:
            continue
        href = a.get("href", "")
        target = href
        try:
            uddg = parse_qs(urlparse(href).query).get("uddg")
            if uddg:
                target = uddg[0]
        except Exception:
            pass
        if target.startswith("//"):
            target = "https:" + target
        title = a.get_text(" ", strip=True)
        snip_el = res.select_one(".result__snippet")
        snippet = snip_el.get_text(" ", strip=True) if snip_el else ""
        if title and target.startswith("http"):
            out.append({"title": title, "url": target, "snippet": snippet})
        if len(out) >= limit:
            break
    return out


@app.post("/search")
async def search(body: SearchBody):
    """Web search via DuckDuckGo's plain results page, read under our own name like every page here. It may turn
    a robot away, and is not asked again under another name: no results is an answer, and the app says so."""
    url = "https://html.duckduckgo.com/html/?q=" + quote_plus(body.query)
    html = ""
    try:
        from crawl4ai import CrawlerRunConfig, CacheMode

        r = await _render(url, CrawlerRunConfig(verbose=False, cache_mode=CacheMode.BYPASS, page_timeout=20000))
        html = getattr(r, "html", "") or ""
    except Refused:
        return {"query": body.query, "results": []}  # the search engine's name resolves nowhere public
    except Exception:
        guard = await netguard.shared()
        async with httpx.AsyncClient(headers={"User-Agent": UA}, timeout=15, follow_redirects=True, proxy=guard.url) as cl:
            resp = await cl.get(url)
            html = resp.text
    return {"query": body.query, "results": _parse_ddg(html, body.max)}


class AuditBody(BaseModel):
    domain: str
    seeds: list[str] = []
    max_pages: int = 150
    # Mirrors AuditCrawlConfig on the TypeScript side. Omitted fields keep the old defaults,
    # so an older client that only sends max_pages behaves exactly as before.
    max_depth: int = 3
    concurrency: int = 6
    timeout_ms: int = 20000
    delay_ms: int = 0
    user_agent: str | None = None
    include_subdomains: bool = False
    include_patterns: list[str] = []
    exclude_patterns: list[str] = []
    snippets: list[dict] = []
    # Each page's main text too, as `excerpt` (extract.py main_text). Only llms.txt asks for it.
    excerpt: bool = False
    # The audited site itself, when it is the user's own dev box (host[:port]): open to this crawl
    # alone (its own netguard listener), for as long as it runs.
    allow_host: str | None = None
    # Leave out what robots.txt disallows for every crawler (or for the one named in user_agent). What it disallows for
    # this crawler by name is left out either way (robots.py).
    respect_robots: bool = True


@app.post("/audit/crawl")
async def audit_crawl(body: AuditBody):
    # The domain's spelling only (a local name, a private address): a site whose bare domain has no
    # address of its own, only www., is still crawled from its seeds, each judged by address.
    verdict = await netguard.judge(f"https://{body.domain}/", body.allow_host, resolve=False)
    if not verdict:
        # No job: the app falls back to its built-in crawler.
        return {"job_id": None, "error": f"refused: {verdict.why}"}
    opts = {
        "max_depth": body.max_depth,
        "concurrency": body.concurrency,
        "timeout_ms": body.timeout_ms,
        "delay_ms": body.delay_ms,
        "include_subdomains": body.include_subdomains,
        "include_patterns": body.include_patterns,
        "exclude_patterns": body.exclude_patterns,
        "snippets": body.snippets,
        "with_excerpt": body.excerpt,
        "respect_robots": body.respect_robots,
    }
    if body.user_agent:
        opts["user_agent"] = body.user_agent
    if body.allow_host:
        opts["allow_host"] = body.allow_host
    job_id = start_job(body.domain, body.seeds, body.max_pages, opts)
    return {"job_id": job_id}


@app.get("/audit/crawl/{job_id}")
async def audit_status(job_id: str):
    job = get_job(job_id)
    if not job:
        return {"status": "error", "done": 0, "total": 0, "error": "not_found"}
    return job
