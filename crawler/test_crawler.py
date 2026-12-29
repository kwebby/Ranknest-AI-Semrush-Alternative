"""
The crawler's own rules: which addresses it opens, who may call it, and what it reads from a page.

Run: python -m unittest (in this folder). Every server here listens on 127.0.0.1 and every address is
written as a number or judged by its spelling, so no test needs the internet. The browser is a stand-in
that fails on every page, so /crawl and /extract read the page plainly, as they do when Chromium can't.
"""

import importlib
import os
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

from fastapi.testclient import TestClient

import netguard
from crawler import _same_site
from extract import extract_snapshot
from sitecheck import _judge_ai_bots

PAGE = """<!doctype html><html lang="en"><head><title>Trail maps</title>
<meta name="description" content="Maps for day hikes"><link rel="canonical" href="https://kelmio.example/maps">
</head><body><nav><a href="/">Home</a></nav><main><h1>Trail maps</h1><p>How to read a map before a walk.</p>
<a href="/maps/north">North loop</a></main><footer>Contact us</footer></body></html>"""


class Site(BaseHTTPRequestHandler):
    """A small site: the page, a redirect inside it and one to another private address."""

    def do_GET(self):
        to = {"/moved": "/maps", "/away": "http://10.0.0.1/admin"}.get(self.path)
        self.send_response(302 if to else 200)
        if to:
            self.send_header("Location", to)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(b"" if to else PAGE.encode())

    def log_message(self, *_):
        pass


class NoBrowser:
    """crawl4ai's crawler when its browser opens no page."""

    def __init__(self, **_):
        pass

    async def start(self):
        pass

    async def close(self):
        pass

    async def arun(self, *_, **__):
        raise RuntimeError("this page did not open")


def service(token: str = "", **env: str):
    """app.py as it starts with this token and these settings: they are read when it is loaded, and the
    proxy in netguard.py belongs to one start of the service."""
    with mock.patch.dict(os.environ, {"SIDECAR_TOKEN": token, **env}):
        for name in ("app", "jobs", "crawler", "sitecheck", "robots", "netguard"):
            sys.modules.pop(name, None)
        return importlib.import_module("app").app


class Addresses(unittest.IsolatedAsyncioTestCase):
    async def test_only_public_addresses_open(self):
        for url in ("http://127.0.0.1/", "http://10.1.2.3/", "http://192.168.1.1/", "http://169.254.169.254/latest", "http://[::1]/",
                    "http://[::ffff:10.0.0.1]/", "http://localhost/", "http://printer/", "http://nas.local/"):
            self.assertFalse(await netguard.judge(url), url)
        self.assertTrue(await netguard.judge("http://93.184.216.34/"))
        self.assertTrue(await netguard.judge("https://kelmio.example/", resolve=False))

    async def test_only_plain_web_addresses(self):
        for url in ("file:///etc/hosts", "raw:<p>x</p>", "data:text/html,x", "ftp://93.184.216.34/", "", "http://"):
            self.assertFalse(await netguard.judge(url), url)
        named = "http://" + "alex:pass" + "@93.184.216.34/"
        self.assertFalse(await netguard.judge(named), "an address with a name and password in it")

    async def test_the_one_private_host_a_request_names(self):
        self.assertTrue(await netguard.judge("http://127.0.0.1:3000/", "127.0.0.1:3000"))
        self.assertFalse(await netguard.judge("http://127.0.0.1:3001/", "127.0.0.1:3000"))


class Callers(unittest.TestCase):
    def test_the_host_header_must_name_this_computer(self):
        with TestClient(service(), base_url="http://127.0.0.1:80") as client:
            self.assertEqual(client.get("/health", headers={"host": "127.0.0.1:80"}).status_code, 200)
            self.assertEqual(client.get("/health", headers={"host": "kelmio.example"}).status_code, 403)

    def test_everything_but_health_wants_the_token(self):
        with TestClient(service("test-token")) as client:
            host = {"host": "localhost:80"}
            self.assertIs(client.get("/health", headers=host).json()["auth"], False)
            self.assertIs(client.get("/health", headers={**host, "x-sidecar-token": "test-token"}).json()["auth"], True)
            self.assertEqual(client.get("/audit/crawl/none", headers=host).status_code, 401)
            self.assertNotEqual(client.get("/audit/crawl/none", headers={**host, "x-sidecar-token": "test-token"}).status_code, 401)


class Reading(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Site)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.host = f"127.0.0.1:{cls.server.server_port}"
        cls.browser = mock.patch.dict(sys.modules, {"crawl4ai": mock.MagicMock(AsyncWebCrawler=NoBrowser)})
        cls.browser.start()
        cls.client = TestClient(service())
        cls.client.__enter__()

    @classmethod
    def tearDownClass(cls):
        cls.client.__exit__(None, None, None)
        cls.browser.stop()
        cls.server.shutdown()
        cls.server.server_close()

    def post(self, path: str, **body):
        return self.client.post(path, json=body, headers={"host": "localhost:80"}).json()

    def test_a_page_and_its_text(self):
        page = self.post("/crawl", url=f"http://{self.host}/moved", allow_host=self.host, html=True)
        self.assertEqual((page["title"], page["h1"], page["finalStatusCode"], page["renderer"]), ("Trail maps", "Trail maps", 200, "http"))
        self.assertTrue(page["finalUrl"].endswith("/maps"))
        self.assertIn("North loop", page["html"])
        text = self.post("/extract", url=f"http://{self.host}/maps", allow_host=self.host)
        self.assertIn("How to read a map", text["markdown"])
        self.assertNotIn("Contact us", text["markdown"])

    def test_private_addresses_are_refused(self):
        self.assertTrue(self.post("/crawl", url=f"http://{self.host}/maps")["error"].startswith("refused: "))
        away = self.post("/crawl", url=f"http://{self.host}/away", allow_host=self.host, html=True)
        self.assertEqual((away["ok"], away["html"]), (False, ""), "a redirect to another private address")

    def test_many_pages_come_back_in_order(self):
        good, bad = f"http://{self.host}/maps", "http://10.0.0.1/"
        results = self.post("/extract_many", urls=[good, bad, good], allow_host=self.host)["results"]
        self.assertEqual([r["ok"] for r in results], [True, False, True])


class Parsing(unittest.TestCase):
    def test_which_links_belong_to_the_site(self):
        same = lambda href, domain, below=False: _same_site(href, domain, below)
        self.assertTrue(same("https://www.kelmio.example/a", "kelmio.example"))
        self.assertTrue(same("https://kelmio.example:8443/a", "kelmio.example"))
        self.assertFalse(same("https://evil.example/?ref=kelmio.example", "kelmio.example"))
        self.assertFalse(same("https://blog.kelmio.example/", "kelmio.example"))
        self.assertTrue(same("https://blog.kelmio.example/", "kelmio.example", True))
        # A site typed with its port, such as one somebody is working on.
        self.assertTrue(same("http://localhost:3000/about", "localhost:3000"))
        self.assertFalse(same("http://localhost:4000/about", "localhost:3000"))

    def test_the_page_record(self):
        page = extract_snapshot("https://kelmio.example/maps", PAGE, 200, {}, 0, False, 0, "kelmio.example")
        self.assertEqual((page["title"], page["metaDescription"], page["canonical"]), ("Trail maps", "Maps for day hikes", "https://kelmio.example/maps"))

    def test_robots_rules_for_ai_crawlers(self):
        rules = {b["bot"]: b["allowed"] for b in _judge_ai_bots("User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nDisallow: /private")}
        self.assertFalse(rules["GPTBot"])
        self.assertTrue(rules["ClaudeBot"])


if __name__ == "__main__":
    unittest.main()
