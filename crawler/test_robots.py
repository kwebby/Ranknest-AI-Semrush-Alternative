"""
robots.txt: the rules alone (the same cases as frontend/lib/http/__tests__/robots/rules.test.ts), then crawls and single pages of
made-up sites on this machine through the whole service.

Run: python -m unittest (in this folder). The browser is a stand-in that opens no page, so every page is read plainly. With the
crawler installed, CRAWLER_TEST_BROWSER=1 uses the real one.
"""

import json
import os
import re
import ssl
import sys
import tempfile
import threading
import time
import tracemalloc
import unittest
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

from fastapi.testclient import TestClient

import robots
from robots import ABOUT, UA, Robots
from test_crawler import service

AT = "https://site.example"
GOOGLE = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"
REAL = os.environ.get("CRAWLER_TEST_BROWSER") == "1"
NAMES = ("RanknestAI-SelfHosted", "RanknestAIBot")


class Rules(unittest.TestCase):
    def says(self, text, want, ua=UA, respect=True):
        r = Robots(text)
        for path, ok in want.items():
            self.assertIs(r.allows(AT + path, ua, respect), ok, f"{path} under\n{text}")

    def test_the_address_in_our_name_is_no_name(self):
        for word in ("ranknestai", "crawler", "com", "https"):
            self.says(f"User-agent: {word}\nDisallow: /\n", {"/": True})
            self.says(f"User-agent: *\nDisallow: /\n\nUser-agent: {word}\nDisallow: /a\n", {"/": False})

    def test_the_longest_rule_decides_and_allow_wins_a_tie(self):
        self.says("User-agent: *\nDisallow: /shop\nAllow: /shop/open\n", {"/": True, "/shop": False, "/shopping": False, "/shop/open/1": True, "/shop/x": False})
        self.says("User-agent: *\nAllow: /shop/open\nDisallow: /shop\n", {"/shop/open": True, "/shop/x": False})
        self.says("User-agent: *\nDisallow: /a\nAllow: /a\n", {"/a": True})
        self.says("User-agent: *\nDisallow: /\nAllow: /$\n", {"/": True, "/a": False})

    def test_stars_and_ends(self):
        self.says("User-agent: *\nDisallow: /*.pdf$\n", {"/a/b.pdf": False, "/b.pdf?x=1": True, "/b.pdfs": True})
        self.says("User-agent: *\nDisallow: /*?sort=\n", {"/shop?sort=a": False, "/shop": True, "/shop?page=2&sort=a": True})
        self.says("User-agent: *\nDisallow: /a*b*c$\n", {"/abcbc": False, "/abcb": True, "/xabc": True})
        self.says("User-agent: *\nDisallow: /ab*ab$\n", {"/ab": True, "/abab": False, "/abxab": False})
        self.says("User-agent: *\nDisallow: *secret\n", {"/x/secret/1": False, "/x": True})

    def test_a_group_of_its_own_replaces_the_one_for_everybody(self):
        text = "User-agent: *\nDisallow: /\n\nUser-agent: RanknestAI-SelfHosted\nDisallow: /private\n"
        self.says(text, {"/": True, "/private/1": False})
        self.says(text, {"/": False}, GOOGLE)
        self.says("User-agent: Googlebot\nUser-agent: ranknestai-selfhosted/1.0\nDisallow: /x\n", {"/x": False, "/y": True})
        self.says("User-agent: Googlebot\nDisallow: /x\n", {"/x": True})
        self.says("User-agent: Googlebot-Image\nDisallow: /\n", {"/x": True}, GOOGLE)

    def test_a_site_that_names_us_is_obeyed_whatever_was_switched_off(self):
        for name in NAMES:
            text = f"User-agent: *\nDisallow: /all\n\nUser-agent: {name}\nDisallow: /\n"
            self.says(text, {"/": False, "/all": False}, UA, False)
            self.says(text, {"/": False}, GOOGLE, False)
            self.says(text, {"/": False}, GOOGLE, True)
        self.says("User-agent: *\nDisallow: /\n", {"/": True}, UA, False)

    def test_the_two_names(self):
        # Its own name says more about this copy than the other one.
        both = "User-agent: RanknestAIBot\nDisallow: /\n\nUser-agent: RanknestAI-SelfHosted\nDisallow: /private\n"
        self.says(both, {"/": True, "/private": False})
        # What is open to RanknestAIBot alone isn't open to every copy.
        self.says("User-agent: *\nDisallow: /\n\nUser-agent: RanknestAIBot\nDisallow: /private\n", {"/": False, "/private": False})

    def test_files_people_really_write(self):
        self.says("\ufeffuser-agent : *  # all\r\ndisallow : /a  # no\r\nDisallow:\r\nSitemap: https://x\r\n", {"/a": False, "/b": True, "/robots.txt": True})
        self.says("Disallow: /\n", {"/": True})
        self.says("User-agent: *\nDisallow: private\n", {"/private": False})
        self.says("User-agent: *\nDisallow: /\n", {"/robots.txt": True})
        self.says("User-agent: *\nDisallow: /caf%C3%A9\nDisallow: /%7ejoe\nDisallow: /a%2Fb\n", {"/café": False, "/caf%c3%a9": False, "/~joe": False, "/a/b": True, "/a%2fb": False})
        self.says("<!doctype html><title>Not found</title>", {"/": True})

    def test_no_file_can_make_it_slow(self):
        text = "User-agent: *\n" + "".join("Disallow: /" + "*a" * 200 + f"b{i}\n" for i in range(9000))
        r = Robots(text[: robots._MAX_BYTES])
        t = time.perf_counter()
        r.allows(AT + "/" + "a" * 9000)
        self.assertLess(time.perf_counter() - t, 2.0)

    def test_no_file_can_fill_the_memory(self):
        text = "".join(f"User-agent: a{i}\n" for i in range(14000)) + "User-agent: RanknestAI-SelfHosted\n" + "Disallow: /p\n" * 5000 + "Allow: /p/open\n"
        tracemalloc.start()
        r = Robots(text[: robots._MAX_BYTES])
        self.assertLess(tracemalloc.get_traced_memory()[1], 60_000_000)
        tracemalloc.stop()
        self.assertIs(r.allows(AT + "/p"), False)
        self.assertIs(r.allows(AT + "/p", "a13999/1.0"), False)
        self.assertIs(r.allows(AT + "/q", GOOGLE), True)

    def test_groups_of_one_name_are_read_together(self):
        self.says("User-agent: RanknestAI-SelfHosted\nDisallow: /a\n\nUser-agent: x\nDisallow: /b\n\nUser-agent: y\nUser-agent: ranknestai-selfhosted\nDisallow: /c\n", {"/a": False, "/b": True, "/c": False})

    def test_named_means_kept_out_by_name(self):
        r = Robots("User-agent: Googlebot\nDisallow: /g\n\nUser-agent: RanknestAIBot\nDisallow: /us\n")
        self.assertEqual([r.names_us(AT + p) for p in ("/g", "/us", "/")], [False, True, False])
        self.assertIs(r.allows(AT + "/g", GOOGLE), False)

    def test_it_says_who_it_is_and_where_to_read_about_it(self):
        self.assertEqual(ABOUT, "https://ranknestai.com/crawler")
        for name in (UA, robots.browser_ua()):
            self.assertIn(f"compatible; RanknestAI-SelfHosted/1.0; +{ABOUT})", name)
        self.assertRegex(robots.browser_ua(), re.escape(ABOUT) + r"\) Chrome/\d{3}\.0\.0\.0 Safari")


def nobodys_certificate():
    """https with a certificate that nobody vouches for."""
    from cryptography import x509  # comes with crawl4ai
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    key, name, now = ec.generate_private_key(ec.SECP256R1()), x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "site.example")]), datetime.now(timezone.utc)
    cert = x509.CertificateBuilder(name, name, key.public_key(), x509.random_serial_number(), now - timedelta(days=1), now + timedelta(days=1)).sign(key, hashes.SHA256())
    pem = serialization.Encoding.PEM
    with tempfile.TemporaryDirectory() as folder:
        file = os.path.join(folder, "site.pem")
        with open(file, "wb") as f:
            f.write(key.private_bytes(pem, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()) + cert.public_bytes(pem))
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(file)
    return context


class Site:
    """A small website that writes down who asked for what."""

    def __init__(self, robots_txt, pages, status=200, tls=None):
        self.seen = []
        outer = self

        class H(BaseHTTPRequestHandler):
            def do_GET(self):
                outer.seen.append((self.path, self.headers.get("user-agent", "")))
                if self.path == "/robots.txt":
                    code, kind, body = status, "text/plain", robots_txt
                elif isinstance(pages.get(self.path), str):  # leads there
                    self.send_response(302)
                    self.send_header("location", pages[self.path])
                    self.send_header("content-length", "0")
                    self.end_headers()
                    return
                elif self.path.split("?")[0] in pages:
                    links = "".join(f'<a href="{h}">{h}</a> ' for h in pages[self.path.split("?")[0]])
                    code, kind, body = 200, "text/html", f"<!doctype html><title>{self.path}</title><h1>Page {self.path}</h1><p>{'Some words. ' * 40}</p>{links}"
                else:
                    code, kind, body = 404, "text/html", "<title>no</title>"
                data = body.encode()
                self.send_response(code)
                self.send_header("content-type", kind)
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *_):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), H)
        if tls:
            self.server.socket = tls.wrap_socket(self.server.socket, server_side=True)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.host = f"127.0.0.1:{self.server.server_port}"
        self.url = f"{'https' if tls else 'http'}://{self.host}"

    def pages(self):
        """What was read, without the files every reader asks for."""
        return {p for p, _ in self.seen if p not in ("/robots.txt", "/llms.txt", "/llms-full.txt", "/favicon.ico")}

    def close(self):
        self.server.shutdown()
        self.server.server_close()


class NoBrowser:
    """crawl4ai's crawler when its browser opens no page."""

    def __init__(self, **_):
        pass

    async def start(self):
        pass

    async def close(self):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        pass

    async def arun(self, *_, **__):
        raise RuntimeError("this page did not open")

    arun_many = arun


PAGES = {"/": ["/open", "/closed/1", "/list?sort=a", "/list"], "/open": ["/closed/2", "/ours"], "/closed/1": [], "/closed/2": [], "/list": [], "/ours": []}


class Service(unittest.TestCase):
    """What the app gets from the addresses it asks."""

    @classmethod
    def setUpClass(cls):
        if not REAL:
            browser = mock.patch.dict(sys.modules, {"crawl4ai": mock.MagicMock(AsyncWebCrawler=NoBrowser)})
            browser.start()
            cls.addClassCleanup(browser.stop)
        # These sites are on this machine, which counts as public here.
        cls.client = TestClient(service(NETGUARD_TEST_ALLOW_LOOPBACK="1"))
        cls.client.__enter__()
        cls.addClassCleanup(cls.client.__exit__, None, None, None)

    def site(self, *args):
        site = Site(*args)
        self.addCleanup(site.close)
        return site

    def ask(self, path, body=None):
        headers = {"host": "localhost:80"}
        return (self.client.get(path, headers=headers) if body is None else self.client.post(path, json=body, headers=headers)).json()

    def audit(self, site, **more):
        job = self.ask("/audit/crawl", {"domain": "127.0.0.1", "seeds": [site.url + "/"], "max_pages": 50, "allow_host": site.host, **more})["job_id"]
        for _ in range(600):
            got = self.ask(f"/audit/crawl/{job}")
            if got["status"] != "running":
                self.assertEqual((got["status"], got["error"]), ("done", None))
                return got
            time.sleep(0.1)
        self.fail("the crawl never ended")

    def test_an_audit_leaves_out_what_the_file_disallows_and_says_so(self):
        site = self.site("User-agent: *\nDisallow: /closed\nDisallow: /*?sort=\n", PAGES)
        got = self.audit(site)
        self.assertEqual(site.pages(), {"/", "/open", "/list", "/ours"})
        self.assertEqual(len(got["pages"]), 4)
        self.assertEqual(got["robots"], {"skipped": 3, "home": False, "named": False})
        self.assertEqual([ua for _, ua in site.seen if "RanknestAI-SelfHosted" not in ua], [], "every request says who we are")
        if REAL:
            self.assertTrue(any("Chrome/" in ua for _, ua in site.seen), "the browser read it too")
        self.assertIn("robots", self.ask("/health")["features"])

    def test_switched_off_it_reads_them_all(self):
        site = self.site("User-agent: *\nDisallow: /closed\n", PAGES)
        got = self.audit(site, respect_robots=False)
        self.assertLessEqual({"/closed/1", "/closed/2"}, site.pages())
        self.assertEqual(got["robots"]["skipped"], 0)

    def test_a_site_that_names_us_is_left_alone(self):
        for name in NAMES:
            site = self.site(f"User-agent: {name}\nDisallow: /\n", PAGES)
            got = self.audit(site, respect_robots=False, user_agent=GOOGLE)
            self.assertEqual((got["pages"], site.pages()), ([], set()), name)
            self.assertEqual(got["robots"], {"skipped": 1, "home": True, "named": True})

    def test_a_chosen_name_is_the_browsers_name_too(self):
        site = self.site("User-agent: *\nDisallow:\n\nUser-agent: Googlebot\nDisallow: /open\n", PAGES)
        got = self.audit(site, user_agent=GOOGLE)
        self.assertNotIn("/open", site.pages())
        self.assertEqual({ua for p, ua in site.seen if p == "/"}, {GOOGLE})
        self.assertEqual(got["robots"], {"skipped": 1, "home": False, "named": False}, "another name's rules kept it out, not ours")

    def test_a_page_that_leads_to_a_closed_one_is_left_out(self):
        pages = {"/": ["/go", "/fine"], "/go": "/closed/1", "/fine": "/open", "/closed/1": [], "/open": []}
        got = self.audit(self.site("User-agent: *\nDisallow: /closed\n", pages))
        self.assertEqual(sorted(p["finalUrl"].rpartition(":")[2].partition("/")[2] for p in got["pages"]), ["", "open"])
        self.assertEqual(got["robots"], {"skipped": 1, "home": False, "named": False})
        got = self.audit(self.site("User-agent: *\nDisallow: /closed\n", pages), respect_robots=False)
        self.assertEqual((len(got["pages"]), got["robots"]["skipped"]), (3, 0))

    def test_a_missing_or_broken_file_says_nothing(self):
        for status in (404, 500):
            site = self.site("User-agent: *\nDisallow: /\n", PAGES, status)
            self.audit(site)
            self.assertIn("/closed/1", site.pages(), status)

    def test_a_bad_certificate_doesnt_hide_the_rules(self):
        """The browser opens such a site, so its robots.txt holds as well."""
        tls = nobodys_certificate()
        site = self.site("User-agent: *\nDisallow: /\n", PAGES, 200, tls)
        got = self.audit(site)
        self.assertEqual((got["pages"], site.pages()), ([], set()))
        self.assertEqual(got["robots"], {"skipped": 1, "home": True, "named": False})
        us = self.site("User-agent: RanknestAIBot\nDisallow: /\n", PAGES, 200, tls)
        self.assertEqual(self.ask("/crawl", {"url": us.url + "/open", "allow_host": us.host})["error"], "refused: robots.txt names this crawler")
        self.assertEqual(us.pages(), set())

    def test_a_page_asked_for_is_read_unless_the_site_names_us(self):
        no_page = (False, "refused: robots.txt names this crawler")
        everybody, us = self.site("User-agent: *\nDisallow: /\n", PAGES), self.site("User-agent: RanknestAI-SelfHosted\nDisallow: /ours\n", PAGES)
        for path, extra in (("/crawl", {}), ("/crawl", {"html": True}), ("/extract", {}), ("/brand/extract", {})):
            got = self.ask(path, {"url": everybody.url + "/open", "allow_host": everybody.host, **extra})
            self.assertTrue(got.get("ok", True) and got["statusCode"] == 200, (path, got))
            self.assertEqual(self.ask(path, {"url": us.url + "/open", "allow_host": us.host, **extra})["statusCode"], 200)
            no = self.ask(path, {"url": us.url + "/ours", "allow_host": us.host, **extra})
            self.assertEqual((no["ok"], no["error"]), no_page, path)
            # Led there from a page that is open: the same answer, and nothing of the page in it.
            ways = {**PAGES, "/away": "/ours", "/near": "/open"}
            led = self.site("User-agent: RanknestAIBot\nDisallow: /ours\n", ways)
            ways["/who"] = led.url.replace("http://", "http://a:b@") + "/ours"
            for way in ("/away", "/who"):
                no = self.ask(path, {"url": led.url + way, "allow_host": led.host, **extra})
                self.assertEqual((no["ok"], no["error"]), no_page, (path, way))
                self.assertNotIn("Page /ours", json.dumps(no))
            self.assertIn("/open", json.dumps(self.ask(path, {"url": led.url + "/near", "allow_host": led.host, **extra})), path)
        many = self.ask("/extract_many", {"urls": [us.url + "/open", us.url + "/ours"], "allow_host": us.host})["results"]
        self.assertEqual([m["ok"] for m in many], [True, False])
        self.assertNotIn("/ours", us.pages())


if __name__ == "__main__":
    unittest.main()
