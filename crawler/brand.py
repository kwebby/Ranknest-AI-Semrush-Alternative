"""
Brand asset / style extraction from a rendered page + its stylesheets.

Given the page HTML (after JS, with an injected `__brandprobe` meta carrying
getComputedStyle samples) plus the text of its linked stylesheets, this teases
out the real brand signals: color palette (by frequency), font families,
border-radius + box-shadow scales, logo / favicon / og:image candidates.

Pure parsing — no network here (the caller fetches HTML, screenshot, and CSS).
"""

from __future__ import annotations

import json
import re
from collections import Counter
from urllib.parse import urljoin, urlparse

from bs4 import BeautifulSoup

HEX_RE = re.compile(r"#(?:[0-9a-fA-F]{3,4}){1,2}\b")
RGB_RE = re.compile(r"rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.%]+))?\s*\)")
FONT_RE = re.compile(r"font-family\s*:\s*([^;}{]+)", re.I)
RADIUS_RE = re.compile(r"border-radius\s*:\s*([^;}{]+)", re.I)
SHADOW_RE = re.compile(r"box-shadow\s*:\s*([^;}{]+)", re.I)
VAR_RE = re.compile(r"(--[A-Za-z0-9-]+)\s*:\s*([^;}{]+)", re.I)
FONTFACE_RE = re.compile(r"@font-face\s*{([^}]*)}", re.I)
FF_FAMILY_RE = re.compile(r"font-family\s*:\s*['\"]?([^'\";}]+)", re.I)
FF_WEIGHT_RE = re.compile(r"font-weight\s*:\s*([^;}]+)", re.I)

GENERIC_FONTS = {
    "sans-serif", "serif", "monospace", "system-ui", "ui-sans-serif", "ui-serif",
    "ui-monospace", "ui-rounded", "inherit", "-apple-system", "blinkmacsystemfont",
    "segoe ui", "roboto", "helvetica", "helvetica neue", "arial", "apple color emoji",
    "segoe ui emoji", "segoe ui symbol", "noto sans", "cursive", "emoji", "math", "fangsong",
}


def _hex_norm(h: str) -> str | None:
    h = h.strip().lower()
    if not h.startswith("#"):
        return None
    h = h[1:]
    if len(h) in (4, 8):  # has alpha — drop it
        h = h[: 3 if len(h) == 4 else 6]
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    if len(h) != 6 or any(c not in "0123456789abcdef" for c in h):
        return None
    return "#" + h


def _rgb_to_hex(m: re.Match) -> str | None:
    try:
        r, g, b = (int(round(float(m.group(i)))) for i in (1, 2, 3))
    except Exception:
        return None
    a = m.group(4)
    if a is not None:
        av = float(a[:-1]) / 100 if a.endswith("%") else float(a)
        if av <= 0.04:  # effectively transparent — ignore
            return None
    if any(v < 0 or v > 255 for v in (r, g, b)):
        return None
    return "#%02x%02x%02x" % (r, g, b)


def _collect_colors(text: str, counter: Counter, weight: int = 1) -> None:
    for m in HEX_RE.finditer(text):
        h = _hex_norm(m.group(0))
        if h:
            counter[h] += weight
    for m in RGB_RE.finditer(text):
        h = _rgb_to_hex(m)
        if h:
            counter[h] += weight


NEXT_FONT_RE = re.compile(r"^__([A-Za-z][A-Za-z0-9 ]*?)(?:_Fallback)?_[0-9a-fA-F]{4,}$")


def _normalize_family(f: str) -> str | None:
    """Next.js next/font hashes families as `__Sora_1a977f` / `__Sora_Fallback_1a977f`.
    Map to the clean family name; drop the *_Fallback_* variants entirely."""
    m = NEXT_FONT_RE.match(f)
    if m:
        if "_Fallback_" in f:
            return None
        return m.group(1).strip()
    return f


def _clean_family(raw: str) -> list[str]:
    out = []
    for part in raw.split(","):
        f = part.strip().strip("'\"").strip()
        if not f or f.startswith("var(") or len(f) >= 40:
            continue
        f = _normalize_family(f)
        if f and f.lower() not in GENERIC_FONTS:
            out.append(f)
    return out


def parse_probe(html: str) -> dict:
    """Read the injected <meta id="__brandprobe" content='{...}'> JSON, if present."""
    try:
        m = re.search(r'id="__brandprobe"[^>]*content=(["\'])(.*?)\1', html, re.S)
        if not m:
            m = re.search(r'content=(["\'])(.*?)\1[^>]*id="__brandprobe"', html, re.S)
        if not m:
            return {}
        raw = m.group(2)
        raw = raw.replace("&quot;", '"').replace("&#34;", '"').replace("&amp;", "&")
        return json.loads(raw)
    except Exception:
        return {}


def _logo_candidates(soup: BeautifulSoup, base: str) -> list[str]:
    cands: list[str] = []
    seen = set()

    def add(u: str | None):
        if not u:
            return
        full = urljoin(base, u.strip())
        if full.startswith("data:") and len(full) > 4000:
            return
        if full not in seen:
            seen.add(full)
            cands.append(full)

    header = soup.find(["header", "nav"]) or soup
    # 1) imgs in header/nav whose src/alt/class hint "logo"/"brand"
    for img in header.find_all("img"):
        blob = " ".join(str(img.get(k, "")) for k in ("src", "alt", "class", "id")).lower()
        if "logo" in blob or "brand" in blob:
            add(img.get("src") or img.get("data-src"))
    # 2) any image-y link in header
    for img in header.find_all("img")[:3]:
        add(img.get("src") or img.get("data-src"))
    # 3) site-wide imgs mentioning logo
    for img in soup.find_all("img"):
        blob = " ".join(str(img.get(k, "")) for k in ("src", "alt", "class", "id")).lower()
        if "logo" in blob:
            add(img.get("src") or img.get("data-src"))
    return cands[:8]


def extract_assets(html: str, base: str) -> dict:
    soup = BeautifulSoup(html or "", "lxml")
    title = (soup.title.get_text(strip=True) if soup.title else "") or ""
    desc = ""
    md = soup.find("meta", attrs={"name": "description"})
    if md and md.get("content"):
        desc = md["content"].strip()

    og = soup.find("meta", attrs={"property": "og:image"}) or soup.find("meta", attrs={"name": "og:image"})
    og_image = urljoin(base, og["content"].strip()) if og and og.get("content") else None

    favicon = None
    for rel in ("icon", "shortcut icon", "apple-touch-icon"):
        link = soup.find("link", attrs={"rel": lambda v: v and rel in " ".join(v if isinstance(v, list) else [v]).lower()})
        if link and link.get("href"):
            favicon = urljoin(base, link["href"].strip())
            break

    # stylesheets (same-origin or google fonts) + inline <style>
    origin = "{0.scheme}://{0.netloc}".format(urlparse(base))
    stylesheet_hrefs, google_fonts = [], []
    for link in soup.find_all("link", rel=lambda v: v and "stylesheet" in (v if isinstance(v, list) else [v])):
        href = link.get("href")
        if not href:
            continue
        full = urljoin(base, href)
        if "fonts.googleapis.com" in full:
            google_fonts.append(full)
        elif urlparse(full).netloc in (urlparse(origin).netloc, ""):
            stylesheet_hrefs.append(full)
    # also <link rel=preconnect/preload as font> google
    for link in soup.find_all("link", href=True):
        if "fonts.googleapis.com/css" in link["href"] and urljoin(base, link["href"]) not in google_fonts:
            google_fonts.append(urljoin(base, link["href"]))

    inline_styles = "\n".join(s.get_text() for s in soup.find_all("style"))[:200000]

    # families from google fonts URLs (?family=Sora:wght@...)
    gf_families = []
    for g in google_fonts:
        for fam in re.findall(r"family=([^:&]+)", g):
            gf_families.append(fam.replace("+", " "))

    return {
        "title": title,
        "description": desc,
        "ogImage": og_image,
        "faviconHref": favicon,
        "logoCandidates": _logo_candidates(soup, base),
        "stylesheetHrefs": stylesheet_hrefs[:6],
        "googleFonts": google_fonts[:6],
        "googleFontFamilies": gf_families,
        "inlineStyles": inline_styles,
    }


def parse_css(css_text: str) -> dict:
    colors: Counter = Counter()
    _collect_colors(css_text, colors, weight=1)
    families: Counter = Counter()
    for m in FONT_RE.finditer(css_text):
        for f in _clean_family(m.group(1)):
            families[f] += 1
    radii = []
    for m in RADIUS_RE.finditer(css_text):
        v = " ".join(m.group(1).split())
        if v and v not in radii and len(v) < 40:
            radii.append(v)
    shadows = []
    for m in SHADOW_RE.finditer(css_text):
        v = " ".join(m.group(1).split())
        if v and v.lower() != "none" and v not in shadows and len(v) < 120:
            shadows.append(v)
    variables = {}
    for m in VAR_RE.finditer(css_text):
        name, val = m.group(1).strip(), " ".join(m.group(2).split())
        if name not in variables and len(val) < 120:
            variables[name] = val
    fontfaces = []
    for m in FONTFACE_RE.finditer(css_text):
        block = m.group(1)
        fam = FF_FAMILY_RE.search(block)
        wt = FF_WEIGHT_RE.search(block)
        if fam:
            fontfaces.append({"family": fam.group(1).strip(), "weight": (wt.group(1).strip() if wt else None)})
    return {
        "colors": colors,
        "families": families,
        "radii": radii[:12],
        "shadows": shadows[:10],
        "variables": variables,
        "fontFaces": fontfaces[:12],
    }


def build_brand(url: str, final_url: str, html: str, screenshot_b64: str | None, css_texts: list[str], status: int) -> dict:
    base = final_url or url
    assets = extract_assets(html, base)
    probe = parse_probe(html)

    colors: Counter = Counter()
    families: Counter = Counter()
    radii: list[str] = []
    shadows: list[str] = []
    variables: dict = {}
    fontfaces: list[dict] = []

    big_css = "\n".join([assets["inlineStyles"], *css_texts])
    parsed = parse_css(big_css)
    colors.update(parsed["colors"])
    families.update(parsed["families"])
    radii = parsed["radii"]
    shadows = parsed["shadows"]
    variables = parsed["variables"]
    fontfaces = parsed["fontFaces"]

    # computed styles from the in-page probe (real, post-CSS-cascade values)
    computed = probe.get("computed") or {}
    for c, n in (probe.get("colors") or {}).items():
        m = RGB_RE.search(c) or HEX_RE.search(c)
        if m:
            h = _rgb_to_hex(m) if c.lower().startswith("rgb") else _hex_norm(m.group(0))
            if h:
                colors[h] += int(n) if str(n).isdigit() else 1
    # fold computed font-families
    for sel, props in computed.items():
        if isinstance(props, dict) and props.get("font"):
            for f in _clean_family(props["font"]):
                families[f] += 3  # weight computed higher than raw CSS mentions

    top_colors = [{"hex": h, "count": n} for h, n in colors.most_common(28)]
    top_fonts = [f for f, _ in families.most_common(8)]

    return {
        "url": url,
        "finalUrl": base,
        "statusCode": status,
        "ok": 200 <= status < 300,
        "title": assets["title"],
        "description": assets["description"],
        "screenshot": screenshot_b64,
        "computed": computed,
        "colorCounts": top_colors,
        "fontFamilies": top_fonts,
        "googleFonts": assets["googleFonts"],
        "googleFontFamilies": list(dict.fromkeys(assets["googleFontFamilies"]))[:8],
        "fontFaces": fontfaces,
        "cssVariables": variables,
        "radii": radii,
        "shadows": shadows,
        "logoCandidates": assets["logoCandidates"],
        "faviconHref": assets["faviconHref"],
        "ogImage": assets["ogImage"],
    }
