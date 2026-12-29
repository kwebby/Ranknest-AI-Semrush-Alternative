"""
Where the sidecar's network stack may connect: the public internet, and nothing on this machine or the
user's network.

Every URL the sidecar reads was named by someone else: a sitemap, a search result, a page, a model. The
app's own API answers GETs on loopback, a router has an admin page, a cloud VM has its metadata service
at 169.254.169.254, and none of them may be reached through the sidecar. Checking the URL it was handed
is not enough: the page can redirect (on its first request, or only on its second), navigate by script
or meta refresh, load images, frames and fetch() calls, and link stylesheets that Brand Voice reads,
anywhere it likes; a Playwright route hook never even sees the hops of a server-side redirect. So:

  judge(url, allow)  at every endpoint, before anything is opened: http(s) only, no credentials in it,
                     and a public host (or the one allowed host). file:, raw:, data: and the rest are
                     refused outright: crawl4ai would read a local file or the URL's own text for them.
  Listener           an egress proxy on 127.0.0.1:<random port>. Chromium starts with --proxy-server
                     pointing at it and --proxy-bypass-list=<-loopback> (so even 127.0.0.1 goes through
                     it), and every httpx client here uses it as its proxy. Every connection, on every
                     hop, from a page, a frame, a script or a worker, reaches the network only here:
                     the name is resolved ONCE, refused unless EVERY address it has is public, and the
                     socket is opened to that very address, so a name that answers differently a
                     moment later (DNS rebinding) changes nothing. CONNECT (https, wss) and
                     absolute-form HTTP are both handled.

"Public" is frontend/lib/http/publicUrl.ts's PRIVATE list and host-name endings, so the app and the
sidecar must agree on it: change both together.
198.18.0.0/15 is public on purpose, as there: fake-IP DNS proxies (Clash, Surge) answer every name
with an address in it.

The one exception is `allow`: ONE host[:port], as the app's URL.host spells it, that may be private,
the user's own property on their own machine. It is open only while the request that named it runs
(an audit crawl has a Listener of its own, so its dev box is open to that crawl alone; on the shared
listener a concurrent request could reach that one host:port meanwhile), and where that host
redirects is judged like any other address.

A proxy the machine already uses (HTTP(S)_PROXY, or on macOS/Windows the system setting, which is
what Chromium used before it was pointed here) is chained to: the target is judged here first, by
every address its name resolves to, and only then handed to that proxy by name. What that cannot
stop: the upstream proxy resolves the name again itself, so a name that answers privately only there
(split-horizon DNS) or only a moment later reaches whatever that proxy can reach. Only http://
upstreams are chained; an https:// or SOCKS one is not, and connections then go out directly.
"""

from __future__ import annotations

import asyncio
import base64
import ipaddress
import os
import socket
import sys
import urllib.request
from contextlib import asynccontextmanager, contextmanager
from urllib.parse import unquote, urlsplit

_V4 = [ipaddress.ip_network(n) for n in (
    "0.0.0.0/8",  # "this network"
    "10.0.0.0/8",  # private
    "100.64.0.0/10",  # carrier-grade NAT
    "127.0.0.0/8",  # loopback
    "169.254.0.0/16",  # link-local, cloud metadata
    "172.16.0.0/12",  # private
    "192.0.0.0/24",  # IETF protocol assignments
    "192.0.2.0/24",  # documentation
    "192.88.99.0/24",  # 6to4 relay
    "192.168.0.0/16",  # private
    "198.51.100.0/24",  # documentation
    "203.0.113.0/24",  # documentation
    "224.0.0.0/4",  # multicast
    "240.0.0.0/4",  # reserved, broadcast
)]
_V6 = [ipaddress.ip_network(n) for n in (
    "::/96",  # unspecified, loopback, IPv4-compatible
    "64:ff9b::/96",  # NAT64: an IPv4 address in disguise
    "64:ff9b:1::/48",  # local-use NAT64
    "100::/64",  # discard
    "2001::/32",  # Teredo
    "2001:db8::/32",  # documentation
    "2002::/16",  # 6to4: an IPv4 address in disguise
    "fc00::/7",  # unique local
    "fe80::/10",  # link-local
    "fec0::/10",  # site-local (deprecated)
    "ff00::/8",  # multicast
)]

PRIVATE_SUFFIXES = (".localhost", ".local", ".internal", ".lan", ".home.arpa", ".intranet", ".corp")

# The test harness's servers listen on 127.0.0.1, which nothing else here may open. Honoured only
# when the sidecar runs without SIDECAR_TOKEN: the launcher always sets one (and drops this
# variable from the sidecar's environment), so a normal start can't turn it on.
_TEST_LOOPBACK = os.environ.get("NETGUARD_TEST_ALLOW_LOOPBACK") == "1" and not os.environ.get("SIDECAR_TOKEN")
if _TEST_LOOPBACK:
    print("netguard: NETGUARD_TEST_ALLOW_LOOPBACK=1, so 127.0.0.0/8 and ::1 count as public (test harness only)", file=sys.stderr, flush=True)

_RESOLVE_TIMEOUT_S = 5
_CONNECT_TIMEOUT_S = 10
_HEAD_TIMEOUT_S = 15
_HEAD_MAX = 64 * 1024


def _ip(text: str):
    try:
        return ipaddress.ip_address(text.strip().strip("[]").split("%")[0])
    except ValueError:
        return None


def is_public_ip(text: str) -> bool:
    """True for an address on the public internet. IPv4-mapped IPv6 (::ffff:10.0.0.1) is judged as its IPv4."""
    ip = _ip(text)
    if ip is None:
        return False
    if ip.version == 6 and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return not any(ip in n for n in (_V4 if ip.version == 4 else _V6))


def private_name(host: str) -> bool:
    """A single-label name, localhost, or a name under one of PRIVATE_SUFFIXES (a bare host)."""
    h = host.lower().rstrip(".")
    return "." not in h or h == "localhost" or h.endswith(PRIVATE_SUFFIXES)


def _openable(addr: str) -> bool:
    """May a connection go to `addr`: a public address (or, under the harness switch, a loopback one)."""
    if is_public_ip(addr):
        return True
    if not _TEST_LOOPBACK:
        return False
    ip = _ip(addr)
    if ip is not None and ip.version == 6 and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return ip is not None and ip.is_loopback


def _key(host: str, port: int | None, scheme: str) -> str:
    """host[:port] as the app's URL.host spells it: lower case, IPv6 in brackets, the default port left out."""
    h = host.strip().strip("[]").lower().rstrip(".")
    shown = f"[{h}]" if ":" in h else h
    return shown if not port or port == (443 if scheme == "https" else 80) else f"{shown}:{port}"


def _allow_key(allow: str | None) -> str | None:
    if not allow:
        return None
    try:
        u = urlsplit("http://" + allow.strip())
        if not u.hostname or u.username is not None:
            return None
        h = u.hostname.rstrip(".")
        shown = f"[{h}]" if ":" in h else h
        return f"{shown}:{u.port}" if u.port else shown
    except ValueError:
        return None


async def _resolve(host: str, port: int | None = None) -> list[str]:
    """Every address `host` has, in the resolver's order; [] when it does not resolve in time."""
    try:
        infos = await asyncio.wait_for(asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM), _RESOLVE_TIMEOUT_S)
    except Exception:
        return []
    return list(dict.fromkeys(i[4][0] for i in infos))


async def _addresses(host: str, port: int | None = None) -> tuple[list[str], str]:
    """(the addresses to connect to, "") when `host` may be opened, else ([], why not)."""
    h = host.strip().strip("[]").lower().rstrip(".")
    if _ip(h) is not None:
        return ([h], "") if _openable(h) else ([], f"{h} is not a public address")
    if private_name(h):
        return [], f"{h} is a local name"
    found = await _resolve(h, port)
    if not found:
        return [], f"{h} does not resolve"
    bad = next((a for a in found if not _openable(a)), None)
    return ([], f"{h} resolves to {bad}, which is not a public address") if bad else (found, "")


class Verdict:
    __slots__ = ("ok", "why")

    def __init__(self, ok: bool, why: str = ""):
        self.ok, self.why = ok, why

    def __bool__(self) -> bool:
        return self.ok


async def judge(url: str, allow: str | None = None, resolve: bool = True) -> Verdict:
    """May the sidecar open `url` at all? `allow` is the one host[:port] that may be private.
    `resolve=False` judges a host name by its spelling only (every connection is judged anyway)."""
    try:
        u = urlsplit(str(url or "").strip())
        host = (u.hostname or "").rstrip(".")
        port = u.port
    except ValueError:
        return Verdict(False, "not a URL")
    if u.scheme not in ("http", "https"):
        return Verdict(False, f"{u.scheme or 'no'} scheme")
    if u.username is not None or u.password is not None:
        return Verdict(False, "credentials in the URL")
    if not host:
        return Verdict(False, "no host")
    if allow and _key(host, port, u.scheme) == _allow_key(allow):
        return Verdict(True)
    if not resolve and _ip(host) is None:
        return Verdict(False, f"{host} is a local name") if private_name(host) else Verdict(True)
    _, why = await _addresses(host, port)
    return Verdict(not why, why)


# ── the machine's own proxy, chained to ────────────────────────────────────────────────────────────

_upstream: dict | None = None


def _upstreams() -> dict:
    """{"http"|"https": (host, port, Proxy-Authorization or None)}: the proxy this machine already uses
    (urllib reads HTTP(S)_PROXY, or the system setting on macOS and Windows). Read once."""
    global _upstream
    if _upstream is None:
        out: dict = {}
        try:
            found = urllib.request.getproxies()
        except Exception:
            found = {}
        for scheme in ("http", "https"):
            raw = (found.get(scheme) or "").strip()
            if not raw:
                continue
            try:
                u = urlsplit(raw if "://" in raw else "http://" + raw)
                port = u.port or 80
            except ValueError:
                continue
            if u.scheme != "http" or not u.hostname:
                print(f"netguard: the {scheme} proxy {u.scheme}://{u.hostname} is not an http:// one, so it is not chained", file=sys.stderr, flush=True)
                continue
            auth = None
            if u.username is not None:
                pair = f"{unquote(u.username)}:{unquote(u.password or '')}".encode()
                auth = "Basic " + base64.b64encode(pair).decode()
            out[scheme] = (u.hostname, port, auth)
        _upstream = out
    return _upstream


async def _upstream_for(scheme: str, host: str):
    up = _upstreams().get(scheme)
    if not up:
        return None
    try:
        # NO_PROXY, or the system's exceptions (may look the name up, so off the event loop).
        if await asyncio.to_thread(urllib.request.proxy_bypass, host):
            return None
    except Exception:
        pass
    return up


# ── the egress proxy ───────────────────────────────────────────────────────────────────────────────


async def _pipe(src, dst) -> None:
    try:
        while chunk := await src.read(65536):
            dst.write(chunk)
            await dst.drain()
    except Exception:
        pass
    finally:
        _close(dst)


def _close(w) -> None:
    try:
        if w is not None:
            w.close()
    except Exception:
        pass


def _headers(rest: bytes) -> list[bytes]:
    """A request's header lines without the hop-by-hop ones this proxy sets itself."""
    drop = (b"proxy-connection:", b"connection:", b"keep-alive:", b"proxy-authorization:")
    return [h for h in rest.split(b"\r\n") if h and not h.lower().startswith(drop)]


def _closing(head: bytes) -> bytes:
    """A response head that tells the browser this connection ends with it. Chromium would otherwise
    send its next request (to any host) down the same connection, past the check."""
    lines = head.rstrip(b"\r\n").split(b"\r\n")
    parts = lines[0].split(b" ", 2)
    if len(parts) > 1 and parts[1].startswith(b"1"):
        return head  # an interim 1xx: the real head comes next
    keep = [lines[0]] + [h for h in lines[1:] if not h.lower().startswith((b"connection:", b"keep-alive:", b"proxy-connection:"))]
    return b"\r\n".join(keep + [b"Connection: close"]) + b"\r\n\r\n"


async def _connect(addrs: list[str], port: int):
    last = None
    for addr in addrs:
        try:
            return await asyncio.wait_for(asyncio.open_connection(addr, port), _CONNECT_TIMEOUT_S)
        except Exception as e:  # that address is unreachable (often IPv6): the next one, all checked
            last = e
    raise last or OSError("no address")


class _Conn:
    __slots__ = ("client", "upstream", "via")

    def __init__(self, client):
        self.client, self.upstream, self.via = client, None, None

    def close(self) -> None:
        _close(self.client)
        _close(self.upstream)


class Listener:
    """One egress proxy on 127.0.0.1. `fixed`: a host[:port] it always lets through (an audit job's own
    dev box); others are let through only within allowing()."""

    def __init__(self, fixed: str | None = None):
        self._fixed = _allow_key(fixed)
        self._allowed: dict[str, int] = {}
        self._conns: set[_Conn] = set()
        self._server = None
        self.port = 0

    async def start(self) -> "Listener":
        if self._server is None:
            self._server = await asyncio.start_server(self._serve, "127.0.0.1", 0)
            self.port = self._server.sockets[0].getsockname()[1]
        return self

    async def close(self) -> None:
        if self._server is not None:
            self._server.close()
        for conn in list(self._conns):
            conn.close()
        self._conns.clear()

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    @property
    def fixed(self) -> str | None:
        """The host[:port] this listener always lets through, for judge()."""
        return self._fixed

    def browser_args(self) -> list[str]:
        return [
            f"--proxy-server={self.url}",
            "--proxy-bypass-list=<-loopback>",  # loopback too: Chromium never proxies it by default
            "--disable-quic",  # QUIC is UDP: it would not go through an HTTP proxy
            "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",  # nor would WebRTC's
        ]

    @contextmanager
    def allowing(self, host: str | None):
        """Let `host` (host[:port]) through, even when private, for as long as the block runs."""
        key = _allow_key(host)
        if key:
            self._allowed[key] = self._allowed.get(key, 0) + 1
        try:
            yield
        finally:
            if key:
                left = self._allowed.get(key, 1) - 1
                if left > 0:
                    self._allowed[key] = left
                else:
                    self._allowed.pop(key, None)
                    # A tunnel the browser keeps for reuse must not outlive the request that opened it.
                    for conn in [c for c in self._conns if c.via == key]:
                        conn.close()

    async def _route(self, host: str, port: int, scheme: str):
        """(addresses to connect to, upstream proxy or None, allowance key or None, why refused)."""
        h = host.strip().strip("[]").lower().rstrip(".")
        key = _key(h, port, scheme)
        if key == self._fixed or key in self._allowed:
            # The user's own machine: straight there (an upstream proxy cannot reach it).
            found = [h] if _ip(h) is not None else await _resolve(h, port)
            return found, None, key, "" if found else f"{h} does not resolve"
        found, why = await _addresses(h, port)
        if why:
            return [], None, None, why
        return found, await _upstream_for(scheme, h), None, ""

    async def _serve(self, reader, writer) -> None:
        conn = _Conn(writer)
        self._conns.add(conn)
        try:
            head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), _HEAD_TIMEOUT_S)
            line, _, rest = head.partition(b"\r\n")
            method, target, version = line.decode("latin1").split(" ", 2)
            tunnel = method.upper() == "CONNECT"
            if tunnel:
                host, _, port_s = target.rpartition(":")
                port, scheme = int(port_s), "https"
            else:
                u = urlsplit(target)
                if u.scheme != "http" or not u.hostname:
                    writer.write(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                    return
                host, port, scheme = u.hostname, u.port or 80, "http"
            addrs, upstream, via, why = await self._route(host, port, scheme)
            if why:
                writer.write(b"HTTP/1.1 403 Forbidden\r\nX-Netguard: refused\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                await writer.drain()
                return
            conn.via = via
            bare = host.strip().strip("[]")
            shown = f"[{bare}]" if ":" in bare else bare
            if upstream:
                up_host, up_port, auth = upstream
                up_r, up_w = await asyncio.wait_for(asyncio.open_connection(up_host, up_port), _CONNECT_TIMEOUT_S)
            else:
                up_r, up_w = await _connect(addrs, port)
            conn.upstream = up_w
            auth_line = [f"Proxy-Authorization: {upstream[2]}".encode("latin1")] if upstream and upstream[2] else []
            if tunnel:
                if upstream:
                    # By name: the upstream may filter on it, and resolves it itself (see the module notes).
                    up_w.write(b"\r\n".join([f"CONNECT {shown}:{port} HTTP/1.1".encode("latin1"), f"Host: {shown}:{port}".encode("latin1"), *auth_line]) + b"\r\n\r\n")
                    await up_w.drain()
                    answer = await asyncio.wait_for(up_r.readuntil(b"\r\n\r\n"), _HEAD_TIMEOUT_S)
                    if answer.split(b" ", 2)[1:2] != [b"200"]:
                        writer.write(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                        await writer.drain()
                        return
                writer.write(b"HTTP/1.1 200 Connection established\r\n\r\n")
                await writer.drain()
                await asyncio.gather(_pipe(reader, up_w), _pipe(up_r, writer))
                return
            u = urlsplit(target)
            path = target if upstream else (u.path or "/") + (f"?{u.query}" if u.query else "")
            up_w.write(b"\r\n".join([f"{method} {path} {version}".encode("latin1"), *_headers(rest), *auth_line, b"Connection: close"]) + b"\r\n\r\n")
            await up_w.drain()
            to_upstream = asyncio.create_task(_pipe(reader, up_w))  # a request body, if any
            try:
                answer = await up_r.readuntil(b"\r\n\r\n")
                writer.write(_closing(answer))
            except asyncio.IncompleteReadError as e:
                writer.write(e.partial)
            except asyncio.LimitOverrunError:
                pass
            await writer.drain()
            await asyncio.gather(to_upstream, _pipe(up_r, writer))
        except Exception:
            pass
        finally:
            conn.close()
            self._conns.discard(conn)


_shared: Listener | None = None
_shared_lock = asyncio.Lock()


async def shared() -> Listener:
    """The process's listener: the shared browser and the endpoints' httpx clients go through it."""
    global _shared
    async with _shared_lock:
        if _shared is None:
            _shared = await Listener().start()
        return _shared


@asynccontextmanager
async def listener(fixed: str | None = None):
    """A listener of its own for one audit crawl (its browser and its httpx clients), closed after it."""
    own = await Listener(fixed).start()
    try:
        yield own
    finally:
        await own.close()
