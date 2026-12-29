"""
crawl4ai-powered site crawler. BFS over the seed URLs (sitemap + discovered
internal links), JS-rendered via crawl4ai, with a JS-off raw fetch per page so
the audit engine can diff rendered-vs-raw (the "invisible web" AI crawlers miss).
Emits PageSnapshot dicts (see extract.py) and progress callbacks.
"""

from __future__ import annotations

import asyncio
import json
import re
import time
from html import unescape as _html_unescape
from urllib.parse import urlparse

import httpx

import netguard
import robots
from extract import extract_snapshot
from robots import UA


async def _raw_fetch(client: httpx.AsyncClient, url: str):
    try:
        r = await client.get(url)
        return r.text, r.status_code, dict(r.headers), str(r.url)
    except Exception:
        return None, 0, {}, url


def _norm(u: str) -> str:
    try:
        p = urlparse(u)
        return (p.scheme + "://" + p.netloc + p.path).rstrip("/").lower()
    except Exception:
        return u.rstrip("/").lower()


SNIPPET_ALLOWED_SCRIPT_HOSTS = ["cdn.jsdelivr.net", "unpkg.com", "cdnjs.cloudflare.com"]

# Mirrors SNIPPET_LIMITS.timeoutMs in frontend/lib/audit/config.ts. A snippet still running
# after this long is reported as too slow, so one promise that never settles can't hold up
# the page (and with it the crawl).
SNIPPET_TIMEOUT_MS = 5000
# Every returned value travels in the page's HTML and then in the saved report. A snippet
# that returned a whole page of text, or a thousand-item array, would bloat both and push
# the results table out sideways, so values are cut here, where they are made.
SNIPPET_MAX_VALUES = 20
SNIPPET_MAX_VALUE_CHARS = 500
SNIPPET_MAX_ERROR_CHARS = 300

# Seeded for every snippet before any of them runs, and replaced by the snippet itself the
# moment its script starts. The only way it survives is a script the browser refused to parse.
_SNIPPET_SYNTAX_ERROR = "didn't run: syntax error"

# Where results wait between the separate scripts: on `window`, under a registry symbol, so
# the page's own code never sees an extra global.
_SNIPPET_STATE = "window[Symbol.for('__seofy_snippets')]"

_SNIPPET_PRELUDE = """
const ALLOWED_HOSTS = __HOSTS__;
const LIMIT_MS = __LIMIT_MS__;
const MAX_VALUES = __MAX_VALUES__;
const MAX_CHARS = __MAX_CHARS__;
const MAX_ERROR = __MAX_ERROR__;
const TIMED_OUT = {};
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '\\u2026' : s);
const reason = (e) => clip(String((e && e.message) || e || 'error'), MAX_ERROR);
// A cell is a string or a finite number. Anything else is written out rather than shown
// as "[object Object]".
const cell = (v) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : String(v);
  if (typeof v === 'string') return clip(v, MAX_CHARS);
  if (v === null || v === undefined) return '';
  let s;
  try { s = typeof v === 'object' ? JSON.stringify(v) : String(v); } catch (e) { s = String(v); }
  return clip(String(s), MAX_CHARS);
};
const settle = (res) => {
  if (res === TIMED_OUT) {
    return { ok: false, error: 'took longer than ' + LIMIT_MS / 1000 + ' seconds, so its result was skipped' };
  }
  if (res && res.__kind === 'data' && Array.isArray(res.value)) {
    return { ok: true, values: res.value.slice(0, MAX_VALUES).map(cell) };
  }
  if (res && res.__kind === 'error') return { ok: false, error: reason(res.value) };
  return { ok: false, error: 'snippet did not return seofy.data(...) or seofy.error(...)' };
};

class SeofyRunner {
  data(v) { return { __kind: 'data', value: Array.isArray(v) ? v : [v] }; }
  error(msg) { return { __kind: 'error', value: String(msg) }; }
  wait(ms) { return new Promise((r) => setTimeout(r, Math.min(Number(ms) || 0, 3000))); }
  loadScript(src) {
    return new Promise((resolve, reject) => {
      let url;
      try { url = new URL(src, location.href); } catch (e) { reject(new Error('bad url')); return; }
      if (url.protocol !== 'https:') { reject(new Error('scripts must load over https')); return; }
      if (!ALLOWED_HOSTS.includes(url.hostname)) { reject(new Error('host not allowed: ' + url.hostname)); return; }
      const el = document.createElement('script');
      el.src = url.href; el.onload = () => resolve(); el.onerror = () => reject(new Error('load failed'));
      document.head.appendChild(el);
    });
  }
}

const out = {};
for (const id of __IDS__) out[id] = { ok: false, error: __SYNTAX__ };
const pending = [];
__STATE__ = {
  run(id, fn) {
    out[id] = { ok: false, error: 'did not finish' };
    let timer;
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(TIMED_OUT), LIMIT_MS); });
    let running;
    try { running = Promise.resolve(fn(new SeofyRunner())); } catch (e) { running = Promise.reject(e); }
    pending.push(
      Promise.race([running, timeout])
        .then(
          (res) => { try { out[id] = settle(res); } catch (e) { out[id] = { ok: false, error: reason(e) }; } },
          (e) => { out[id] = { ok: false, error: reason(e) }; },
        )
        .finally(() => clearTimeout(timer)),
    );
    return true;
  },
  settled() { return Promise.allSettled(pending).then(() => out); },
};
return true;
"""

# Runs last and RETURNS its promise, so crawl4ai waits for every snippet before it captures
# the HTML. The results go on <html> as a data attribute: an injected <meta> in <head> gets
# stripped by frameworks that manage the head (React/Next hydration removes unknown nodes),
# which silently lost every result on those sites. The <meta> stays as a fallback.
_SNIPPET_COLLECTOR = """
const state = __STATE__;
if (!state) return false;
return state.settled().then((out) => {
  const payload = JSON.stringify(out);
  try { document.documentElement.setAttribute('data-seofy-snippets', payload); } catch (e) {}
  try {
    let meta = document.getElementById('__seofy_snippets');
    if (!meta) {
      meta = document.createElement('meta');
      meta.id = '__seofy_snippets';
      (document.head || document.documentElement).appendChild(meta);
    }
    meta.setAttribute('content', payload);
  } catch (e) {}
  return Object.keys(out).length;
});
"""


def _snippet_ids(snippets: list[dict]) -> list[str]:
    """The ids _build_snippet_js runs, in its order (snippets without code are skipped)."""
    return [str(s.get("id") or f"snippet_{i}") for i, s in enumerate(snippets) if s.get("code")]


def _build_snippet_js(snippets: list[dict]) -> list[str]:
    """
    The scripts crawl4ai runs on each page for the user's snippets, in order: a prelude, one
    script per snippet, then a collector that waits for them and writes the results out.

    One script per snippet, because crawl4ai runs each list item in its own page.evaluate and
    carries on when one fails: a syntax error now costs that snippet alone. When every snippet
    was inlined into one script, a single typo blanked every snippet on every page.

    The snippets START together and the collector waits for all of them, each raced against
    SNIPPET_TIMEOUT_MS. A page costs as long as its slowest snippet, not the sum, and a promise
    that never settles is reported instead of stalling the crawl. crawl4ai wraps each script as
    `return await (async () => { <script> })()`, so the collector's returned promise is awaited
    before the HTML is captured. The old single script was a bare `(async () => {...})();`
    statement that nothing awaited, so anything slower than a microtask (seofy.wait,
    seofy.loadScript) landed after the capture and every snippet on that page came back empty.

    Snippet code is still inlined TEXTUALLY, never compiled with new Function(): a site with a
    strict Content-Security-Policy blocks dynamic code compilation, which silently killed every
    snippet on CSP-protected pages.

    The contract is deliberately four methods — `data`, `error`, `wait`, `loadScript`.
    Screaming Frog also exposes saveText()/saveUrls(), which write to the user's disk; we do
    not, because nothing we need justifies giving page-context JavaScript a write primitive.
    A snippet that throws is caught and reported per URL rather than killing the page.
    """
    ids = _snippet_ids(snippets)
    prelude = (
        _SNIPPET_PRELUDE.replace("__HOSTS__", json.dumps(SNIPPET_ALLOWED_SCRIPT_HOSTS))
        .replace("__LIMIT_MS__", str(SNIPPET_TIMEOUT_MS))
        .replace("__MAX_VALUES__", str(SNIPPET_MAX_VALUES))
        .replace("__MAX_CHARS__", str(SNIPPET_MAX_VALUE_CHARS))
        .replace("__MAX_ERROR__", str(SNIPPET_MAX_ERROR_CHARS))
        .replace("__IDS__", json.dumps(ids))
        .replace("__SYNTAX__", json.dumps(_SNIPPET_SYNTAX_ERROR))
        .replace("__STATE__", _SNIPPET_STATE)
    )
    scripts = [prelude]
    with_code = [s for s in snippets if s.get("code")]
    for sid, s in zip(ids, with_code):
        # The code sits on lines of its own, so a trailing // comment can't swallow the `});`.
        scripts.append(
            "const __seofyState = " + _SNIPPET_STATE + ";\n"
            "if (!__seofyState) return false;\n"
            "return __seofyState.run(" + json.dumps(sid) + ", async function (seofy) {\n"
            + s["code"]
            + "\n});\n"
        )
    scripts.append(_SNIPPET_COLLECTOR.replace("__STATE__", _SNIPPET_STATE))
    return scripts


_SNIPPET_ATTR_RE = re.compile(r'\sdata-seofy-snippets="[^"]*"')
# Quoted values are matched whole: the payload may hold a ">" the browser left unescaped.
_SNIPPET_META_RE = re.compile(r'<meta\b(?:[^>"]|"[^"]*")*?id="__seofy_snippets"(?:[^>"]|"[^"]*")*>')


def _strip_snippet_channel(html: str) -> str:
    """The rendered HTML without our result channel, so the audit measures the page, not our payload."""
    return _SNIPPET_META_RE.sub("", _SNIPPET_ATTR_RE.sub("", html or ""))


def _script_failure(js_result, index: int) -> str | None:
    """The browser's own words for why script `index` didn't parse, from crawl4ai's per-script results."""
    try:
        item = (js_result or {}).get("results", [])[index]
    except (AttributeError, IndexError, TypeError):
        return None
    if not isinstance(item, dict) or item.get("success") is not False:
        return None
    m = re.search(r"SyntaxError:\s*([^\n]+)", str(item.get("error") or ""))
    return m.group(1).strip()[:200] if m else None


def _read_snippet_results(
    html: str,
    ids: list[str] | None = None,
    js_result=None,
    missing: str = "didn't run on this page",
) -> dict:
    """
    Pull the snippet results back out of the rendered HTML.

    With `ids`, every snippet gets an entry: one with no result says it didn't run, rather than
    vanishing (a page with no entries used to drop out of the results table with no reason). A
    snippet the browser couldn't parse gets the browser's message when crawl4ai kept it.
    """
    html = html or ""
    out: dict = {}
    # Prefer the <html data-seofy-snippets> attribute; fall back to the <meta> tag.
    m = re.search(r'data-seofy-snippets="([^"]*)"', html) or re.search(
        r'<meta\b(?:[^>"]|"[^"]*")*?id="__seofy_snippets"(?:[^>"]|"[^"]*")*?content="([^"]*)"', html
    )
    if m:
        # The browser entity-escapes the attribute on serialisation (&quot;, &amp;, and &nbsp;
        # for a non-breaking space in page text). One unescape pass undoes exactly that.
        try:
            parsed = json.loads(_html_unescape(m.group(1)))
            if isinstance(parsed, dict):
                out = parsed
        except Exception:
            out = {}
    if ids is None:
        return out
    for i, sid in enumerate(ids):
        res = out.get(sid)
        if not isinstance(res, dict):
            out[sid] = {"ok": False, "error": missing}
        elif res.get("error") == _SNIPPET_SYNTAX_ERROR:
            # Script 0 is the prelude, so snippet i is script i + 1.
            detail = _script_failure(js_result, i + 1)
            if detail:
                res["error"] = f"{_SNIPPET_SYNTAX_ERROR} ({detail})"
    return out


def _compile_patterns(sources: list[str] | None) -> list[re.Pattern]:
    """User-supplied regexes: a bad one is skipped rather than killing the crawl."""
    out: list[re.Pattern] = []
    for src in sources or []:
        if not src.strip():
            continue
        try:
            out.append(re.compile(src))
        except re.error:
            pass
    return out


def _same_site(href: str, domain: str, include_subdomains: bool) -> bool:
    """
    Host equality, not substring containment. `domain in urlparse(href).netloc` used to
    treat evil.com/?ref=example.com as internal. A site typed with a port (localhost:3000) is that port only.
    """
    try:
        p = urlparse(href)
        host = (p.netloc.rpartition("@")[2] if re.search(r":\d+$", domain) else p.hostname) or ""
    except Exception:
        return False
    def strip_www(h: str) -> str:
        return h[4:] if h.startswith("www.") else h

    host = strip_www(host.lower())
    base = strip_www(domain.lower())
    return host == base or (include_subdomains and host.endswith("." + base))


async def crawl_site(
    domain: str,
    seeds: list[str],
    max_pages: int,
    in_sitemap: set[str],
    progress_cb=None,
    *,
    max_depth: int = 3,
    concurrency: int = 6,
    timeout_ms: int = 20000,
    delay_ms: int = 0,
    user_agent: str = UA,
    include_subdomains: bool = False,
    include_patterns: list[str] | None = None,
    exclude_patterns: list[str] | None = None,
    snippets: list[dict] | None = None,
    with_excerpt: bool = False,
    guard: netguard.Listener | None = None,
    respect_robots: bool = True,
    left_out: dict | None = None,
):
    """
    Crawl up to max_pages, return a list of PageSnapshot dicts.

    The keyword args mirror AuditCrawlConfig on the TypeScript side so a user's switches
    mean the same thing whether the crawl runs here or in the built-in fallback crawler.

    `with_excerpt` (llms.txt) adds each page's main text to its snapshot, as `excerpt`.

    `guard` is the netguard listener the crawl's browser and raw fetches go through (jobs.py gives
    each crawl its own); every seed is judged before it is queued, and every page, redirect hop and
    discovered link again as it connects.

    robots.txt (robots.py) holds for the seeds as for every link. `left_out`, when given, is told how many addresses it
    kept out (`skipped`), whether a home page is one of them (`home`), and whether one of them was kept from this crawler by
    its name (`named`).
    """
    try:
        from crawl4ai import AsyncWebCrawler, BrowserConfig, CrawlerRunConfig, CacheMode
    except Exception as e:  # crawl4ai not installed → signal caller to fall back
        raise RuntimeError(f"crawl4ai_unavailable: {e}")

    guard = guard or await netguard.shared()
    home = f"https://{domain}/"
    # The seeds come from the audited site's sitemap, which can name anything: http(s) to a public
    # address only (or the job's own dev box).
    candidates = seeds or [home]
    verdicts = await asyncio.gather(*(netguard.judge(s, guard.fixed) for s in candidates))
    left_out = left_out if left_out is not None else {}
    left_out.update(skipped=0, home=False, named=False)
    refused: set[str] = set()

    async def may_read(url: str) -> bool:
        if url in refused:
            return False
        rules = await robots.of(url, guard)
        if rules.allows(url, user_agent, respect_robots):
            return True
        refused.add(url)
        left_out.update(skipped=len(refused), home=left_out["home"] or urlparse(url).path in ("", "/"), named=left_out["named"] or rules.names_us(url))
        return False

    queue: list[tuple[str, int]] = [(s, 0) for s, ok in zip(candidates, verdicts) if ok and await may_read(s)]
    seen = {_norm(u) for u, _ in queue}
    out: list[dict] = []

    includes = _compile_patterns(include_patterns)
    excludes = _compile_patterns(exclude_patterns)

    def allowed(href: str) -> bool:
        if not href.startswith("http"):
            return False
        if not _same_site(href, domain, include_subdomains):
            return False
        if includes and not any(p.search(href) for p in includes):
            return False
        if any(p.search(href) for p in excludes):
            return False
        return True

    if not queue:
        return out
    browser_cfg = BrowserConfig(headless=True, verbose=False, user_agent=robots.browser_ua() if user_agent == UA else user_agent, extra_args=guard.browser_args())
    active_snippets = [s for s in (snippets or []) if s.get("enabled", True) and s.get("code")]
    snippet_ids = _snippet_ids(active_snippets)
    # Quiet: the log would hold every address read.
    run_kwargs = dict(verbose=False, cache_mode=CacheMode.BYPASS, page_timeout=timeout_ms, wait_until="domcontentloaded")
    if active_snippets:
        # Same mechanism the brand probe already uses: inject JS, read the result back
        # out of the rendered HTML. A list: crawl4ai runs each script separately (see
        # _build_snippet_js for why that matters).
        run_kwargs["js_code"] = _build_snippet_js(active_snippets)
        run_kwargs["delay_before_return_html"] = 1.0
        # Snippets must run against a SETTLED page. On "domcontentloaded" the JS executes
        # before framework hydration, and React then rewrites <html>, discarding the
        # results — the snippet appeared to run (js_execution_result: success) but nothing
        # came back. Waiting for network idle costs ~2s per page and is worth it.
        run_kwargs["wait_until"] = "networkidle"
    run_cfg = CrawlerRunConfig(**run_kwargs)

    async with httpx.AsyncClient(headers={"User-Agent": user_agent}, timeout=timeout_ms / 1000, follow_redirects=True, proxy=guard.url) as raw_client, \
            AsyncWebCrawler(config=browser_cfg) as crawler:
        while queue and len(out) < max_pages:
            batch = queue[:concurrency]
            queue = queue[concurrency:]
            urls = [u for u, _ in batch]
            depths = {u: d for u, d in batch}

            try:
                results = await crawler.arun_many(urls=urls, config=run_cfg)
            except Exception:
                results = []

            # The batch's raw fetches (for the rendered-vs-raw diff) run together, not one after
            # another: in turn they took longer than the render itself and a 1,000-page deep crawl
            # ran past the audit's patience. Only after the render, so the site never sees more than
            # `concurrency` requests at once.
            async def timed_raw(u: str):
                t0 = time.time()
                res = await _raw_fetch(raw_client, u)
                return res, int((time.time() - t0) * 1000)

            raws = dict(zip(urls, await asyncio.gather(*(timed_raw(u) for u in urls))))
            results = list(results) if results else []
            by_url = {getattr(r, "url", None): r for r in results}

            for url in urls:
                (raw_html, raw_status, raw_headers, raw_final), load_ms = raws[url]
                r = by_url.get(url)

                rendered = getattr(r, "html", None) if r else None
                status = getattr(r, "status_code", None) if r else None
                headers = getattr(r, "response_headers", None) if r else None
                final_url = getattr(r, "redirected_url", None) or getattr(r, "url", None) if r else None
                # A redirect can end on a page that robots.txt disallows, which is only known afterwards.
                landed = final_url or raw_final
                if landed and landed != url and landed.startswith(("http://", "https://")) and not await may_read(landed):
                    continue

                html = rendered or raw_html or ""
                snippet_results = None
                if active_snippets:
                    snippet_results = _read_snippet_results(
                        html,
                        snippet_ids,
                        getattr(r, "js_execution_result", None) if r else None,
                        missing="didn't run on this page" if rendered else "didn't run: the page couldn't be opened in the browser",
                    )
                    # The results ride in the page's own HTML; take them out again before the
                    # audit measures the page (HTML size and text ratio would count our payload).
                    html = _strip_snippet_channel(html)
                snap = extract_snapshot(
                    url=url,
                    html=html,
                    status=status or raw_status or 0,
                    headers=headers or raw_headers or {},
                    depth=depths.get(url, 0),
                    in_sitemap=_norm(url) in in_sitemap,
                    load_ms=load_ms,
                    domain=domain,
                    final_url=final_url or raw_final,
                    raw_html=raw_html if rendered else None,
                    with_excerpt=with_excerpt,
                )
                if snippet_results is not None:
                    snap["snippets"] = snippet_results
                out.append(snap)
                if len(out) >= max_pages:
                    break

                # enqueue internal links (bounded depth)
                if snap["crawlDepth"] < max_depth:
                    for link in snap["internalLinks"]:
                        href = link["href"]
                        if _norm(href) not in seen and allowed(href):
                            if len(out) + len(queue) >= max_pages * 2:
                                break
                            if not await may_read(href):
                                continue
                            seen.add(_norm(href))
                            queue.append((href, snap["crawlDepth"] + 1))

            if progress_cb:
                progress_cb(len(out), min(max_pages, len(out) + len(queue)))
            if delay_ms and queue:
                await asyncio.sleep(delay_ms / 1000)

    return out
