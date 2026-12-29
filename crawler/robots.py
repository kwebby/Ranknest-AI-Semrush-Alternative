"""
robots.txt, as RFC 9309 has it, and what this crawler makes of it.

A copy of RanknestAI that somebody runs is nobody's robot but theirs, so it has a name of its own: RanknestAI-SelfHosted.
Two promises, and they aren't the same:
- A site that names RanknestAI-SelfHosted, or RanknestAIBot, in its robots.txt is obeyed by everything here, whatever name a
  request asks to read under and whatever was switched off. Where it names both, the first says what holds for this copy.
- What a site tells every crawler (`User-agent: *`), or the crawler whose name was chosen for an audit, is obeyed by site
  crawls unless "Respect robots.txt" was switched off, for a site of one's own. A page somebody asks for by its address is
  read as a browser would read it.

The app reads a robots.txt by the same rules in frontend/lib/http/robots.ts: change them together.
"""

from __future__ import annotations

import asyncio
import re
import time
from itertools import chain, islice
from urllib.parse import quote, urlsplit

import httpx

import netguard

NAME = "RanknestAI-SelfHosted"
# Whoever keeps one of these out means this copy too.
NAMES = (NAME, "RanknestAIBot")
# Not the address of the repository: many sites turn away every robot with "semrush" in its name.
ABOUT = "https://ranknestai.com/crawler"
UA = f"Mozilla/5.0 (compatible; {NAME}/1.0; +{ABOUT})"

# What the standard asks a reader to take at least (section 2.5).
_MAX_BYTES = 512 * 1024
_MAX_RULES = 5000
_KEEP_S = 3600
_KEEP_MANY = 2000
_KEEP_TEXT = 16 * 1024 * 1024  # of all kept files together; what is made of one takes several times its length


def browser_ua() -> str:
    """The browser's name: ours, in the shape search engines use, so a site that looks for a modern browser still serves one."""
    return f"Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; {NAME}/1.0; +{ABOUT}) Chrome/{_chrome()}.0.0.0 Safari/537.36"


_CHROME: str | None = None


def _chrome() -> str:
    """The version of the Chromium that Playwright brings."""
    global _CHROME
    if _CHROME is None:
        _CHROME = "140"
        try:
            import json
            import os

            import playwright

            with open(os.path.join(playwright.__path__[0], "driver", "package", "browsers.json"), encoding="utf-8") as f:
                _CHROME = next(b["browserVersion"].split(".")[0] for b in json.load(f)["browsers"] if b["name"] == "chromium")
        except Exception:
            pass
    return _CHROME


_FREE = frozenset(b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")


def _spelled(path: str) -> str:
    """One spelling for a path or a rule: letters that needn't be %-escaped aren't, everything outside ASCII is, and an escaped
    character that means something (%2F) stays apart from the plain one."""
    path = "".join(c if c.isascii() else quote(c, errors="replace") for c in path)

    def one(m: re.Match) -> str:
        code = int(m.group(1), 16)
        return chr(code) if code in _FREE else m.group(0).upper()

    return re.sub(r"%([0-9A-Fa-f]{2})", one, path)


class Rule:
    __slots__ = ("allow", "length", "parts", "end")

    def __init__(self, allow: bool, path: str) -> None:
        spelled = _spelled(path if path.startswith(("/", "*")) else f"/{path}")
        self.allow, self.length, self.end = allow, len(spelled), spelled.endswith("$")
        self.parts = re.split(r"\*+", spelled[:-1] if self.end else spelled)

    def fits(self, path: str) -> bool:
        """Part after part, each at the first place it is found: no going back, so no rule can make this slow."""
        if not path.startswith(self.parts[0]):
            return False
        at = len(self.parts[0])
        if len(self.parts) == 1:
            return not self.end or at == len(path)
        *between, last = self.parts[1:]
        for part in between:
            found = path.find(part, at)
            if found < 0:
                return False
            at = found + len(part)
        return len(path) - len(last) >= at and path.endswith(last) if self.end else path.find(last, at) >= 0


class Group:
    """The rules for one name. The longest rule that fits decides, and Allow wins a tie.

    They are kept as the file has them, in blocks that names share: a file with thousands of names over thousands of rules
    would fill the memory if each name had a copy."""

    def __init__(self) -> None:
        self.blocks: list[list[Rule]] = []

    def allows(self, url: str) -> bool:
        p = urlsplit(url)
        path = _spelled((p.path or "/") + (f"?{p.query}" if p.query else ""))[:8192]
        if path == "/robots.txt":
            return True
        rules = islice(chain.from_iterable(self.blocks), _MAX_RULES)
        best = max(((r.length, r.allow) for r in rules if r.fits(path)), default=None)
        return best is None or best[1]


class Robots:
    """One robots.txt."""

    def __init__(self, text: str) -> None:
        self.groups: dict[str, Group] = {}
        self.size = len(text)
        names: set[str] = set()
        block: list[Rule] | None = None
        for raw in text.lstrip("\ufeff").splitlines():
            key, colon, value = raw.split("#", 1)[0].partition(":")
            key, value = key.strip().lower(), value.strip()
            if not colon:
                continue
            if key == "user-agent":
                if block is not None:
                    names, block = set(), None
                # "RanknestAI-SelfHosted/1.0" and "RanknestAI-SelfHosted" are the same name.
                name = "*" if value == "*" else (re.match(r"[A-Za-z0-9_-]+", value) or [""])[0].lower()
                if name:
                    names.add(name)
                    self.groups.setdefault(name, Group())
            elif key in ("allow", "disallow"):
                if block is None:
                    block = []
                    for name in names:
                        self.groups[name].blocks.append(block)
                if value and names and len(block) < _MAX_RULES:  # "Disallow:" with nothing says nothing
                    block.append(Rule(key == "allow", value))

    def named(self) -> Group | None:
        """The rules for this copy by name: under its own, else under RanknestAIBot."""
        return next((self.groups[n.lower()] for n in NAMES if n.lower() in self.groups), None)

    def for_agent(self, user_agent: str) -> Group | None:
        """The group for a whole User-Agent line: the longest name in it that has one, else the one for everybody. The web
        address in it is no name."""
        own = [w for w in re.findall(r"[a-z0-9_-]+", re.sub(r"https?://\S+", " ", user_agent.lower())) if w in self.groups]
        return self.groups[max(own, key=len)] if own else self.groups.get("*")

    def names_us(self, url: str) -> bool:
        """Whether the site keeps this copy out of this page by name."""
        ours = self.named()
        return ours is not None and not ours.allows(url)

    def allows(self, url: str, user_agent: str = UA, respect: bool = True) -> bool:
        if self.names_us(url):
            return False
        if not respect:
            return True
        group = self.for_agent(user_agent)
        return group.allows(url) if group else True


_NOTHING = Robots("")
_kept: dict[str, tuple[float, Robots]] = {}
_asking: dict[str, asyncio.Lock] = {}


async def of(url: str, guard: "netguard.Listener") -> Robots:
    """The robots.txt that holds for `url`, read through netguard and kept for an hour. A site without one, or whose one can't
    be read, says nothing. The browser opens a site with a bad certificate, so that doesn't hide its rules here either."""
    p = urlsplit(url)
    if p.scheme not in ("http", "https") or not p.netloc:
        return _NOTHING
    origin = f"{p.scheme}://{p.netloc.rpartition('@')[2].lower()}"
    lock = _asking.setdefault(origin, asyncio.Lock())
    try:
        async with lock:
            kept = _kept.get(origin)
            if kept and kept[0] > time.monotonic():
                return kept[1]
            found = _NOTHING
            try:
                async with httpx.AsyncClient(headers={"User-Agent": UA}, timeout=10, follow_redirects=True, max_redirects=5, proxy=guard.url, verify=False) as c:
                    async with c.stream("GET", f"{origin}/robots.txt") as r:
                        kind = r.headers.get("content-type", "").lower()
                        if r.status_code == 200 and "html" not in kind:
                            body = bytearray()
                            async for part in r.aiter_bytes():
                                body += part
                                if len(body) >= _MAX_BYTES:
                                    break
                            found = Robots(bytes(body[:_MAX_BYTES]).decode("utf-8", errors="replace"))
            except Exception:
                pass
            _kept.pop(origin, None)
            while _kept and (len(_kept) >= _KEEP_MANY or found.size + sum(r.size for _, r in _kept.values()) > _KEEP_TEXT):
                _kept.pop(next(iter(_kept)))
            _kept[origin] = (time.monotonic() + _KEEP_S, found)
            return found
    finally:
        if not lock.locked():
            _asking.pop(origin, None)


async def keeps_us_out(url: str, guard: "netguard.Listener") -> bool:
    """Whether the site names this copy and doesn't want it on this page."""
    return (await of(url, guard)).names_us(url)
