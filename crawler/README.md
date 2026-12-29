# RanknestAI crawler

A small Python service (FastAPI + [crawl4ai](https://github.com/unclecode/crawl4ai)) that opens web
pages in a headless Chromium for the app: whole-site audits, page text for research and writing, the
internal link map, brand colours and fonts. It only reads pages and returns what it found; the app
does all the checks and scoring. The app works without it, with a plain page reader that doesn't run
scripts.

The launcher (`scripts/start.mjs`) installs it and starts it with the app, so normally there is
nothing to do here.

## Run it by hand

You need Python 3.10 or newer.

```bash
cd crawler
SIDECAR_TOKEN=choose-a-token ./run.sh
```

The first run creates `.venv`, installs `requirements.txt` and downloads Chromium. The service then
listens on `127.0.0.1:8800` (`CRAWLER_PORT` changes the port). Start the app with the same token:

```
CRAWL_SERVICE_URL=http://localhost:8800
CRAWL_SERVICE_TOKEN=choose-a-token
```

`EXTRACT_CONCURRENCY` sets how many pages are open at once outside audits (default 5).

## Endpoints

| Method | Path | What it does |
|---|---|---|
| GET | `/health` | says it is up, whether the token sent is the right one (`auth`), and its `features` |
| POST | `/crawl` | one page: status, title, meta tags, H1, word count; with `html: true` also the rendered document (up to 4 MB) |
| POST | `/extract` | one page's main content as Markdown, without menus, footers and cookie banners |
| POST | `/extract_many` | the same for up to 25 pages, in input order; `stream: true` sends one JSON line per page as it finishes |
| POST | `/search` | web search results, from DuckDuckGo. It often gives a crawler that says its name none at all |
| POST | `/brand/extract` | screenshot, colours, fonts and logo of a page |
| POST | `/audit/crawl` | starts a site crawl and returns `{ job_id }` |
| GET | `/audit/crawl/{job_id}` | the crawl's progress, then its pages |

## What it may reach, and who may call it

- **Public addresses only.** `netguard.py` refuses this computer, the local network and anything that
  isn't http(s), on every connection a page makes, redirects included. A request can name one private
  host in `allow_host`, for your own site on a development server. A refusal is answered with
  `error: "refused: …"`.
- **Only the app may call it.** The `Host` header must name this computer (`SIDECAR_ALLOWED_HOSTS`
  adds others, as comma-separated `host:port`), and when `SIDECAR_TOKEN` is set every endpoint but
  `/health` wants it in the `X-Sidecar-Token` header. Without a token, any program on this computer
  can use the service.

## Its name, and robots.txt

It says it is `RanknestAI-SelfHosted`, with a link to this project's page (`robots.py`).

- A site that names `RanknestAI-SelfHosted` or `RanknestAIBot` in its robots.txt is obeyed by every endpoint, always. The
  answer is an `error` that says so.
- What a site tells every crawler (`User-agent: *`) is obeyed by site crawls (`/audit/crawl`), unless `respect_robots` is
  false in the crawl's settings. That's for a site of your own.
- One page that somebody asked for by its address is read as a browser would read it.

## Files

- `app.py`: the endpoints and the shared browser
- `netguard.py`: the address check, and the local proxy that every connection goes through
- `robots.py`: the crawler's name, and what a robots.txt says to it. `frontend/lib/http/robots.ts` has the same rules
- `crawler.py`, `jobs.py`: the audit's site crawl and its running jobs
- `extract.py`: HTML to the page record the audit reads
- `sitecheck.py`: robots.txt rules for AI crawlers, and llms.txt
- `brand.py`: colours, fonts and logos

The page and site records must match the types in `frontend/lib/audit/types.ts`.

## Tests

```bash
cd crawler
.venv/bin/python -m unittest
```

They start small servers on this computer and need neither the internet nor a browser. With the crawler
installed, `CRAWLER_TEST_BROWSER=1` reads their pages with the real one. To try the browser against a
page of your own on `127.0.0.1`, send `allow_host`, or start the service without a token and with
`NETGUARD_TEST_ALLOW_LOOPBACK=1`.
