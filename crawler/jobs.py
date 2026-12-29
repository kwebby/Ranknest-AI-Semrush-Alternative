"""In-memory asyncio job registry for site crawls."""

from __future__ import annotations

import asyncio
import uuid

import netguard
from crawler import crawl_site
from sitecheck import build_site

_JOBS: dict[str, dict] = {}


def _prune():
    if len(_JOBS) < 40:
        return
    done = sorted((j for j in _JOBS.values() if j["status"] != "running"), key=lambda j: j.get("finished", 0))
    for j in done[: len(_JOBS) - 30]:
        _JOBS.pop(j["id"], None)


async def _run(job: dict, domain: str, seeds: list[str], max_pages: int, opts: dict | None = None):
    opts = dict(opts or {})
    allow = opts.pop("allow_host", None)
    try:
        in_sitemap = {s.rstrip("/").lower() for s in seeds}

        def progress(done, total):
            job["done"] = done
            job["total"] = total

        # The crawl's own egress proxy: the user's dev box (allow_host) is open to this crawl
        # alone, never to the pages other requests are reading meanwhile, and only while it runs.
        async with netguard.listener(allow) as guard:
            pages = await crawl_site(domain, seeds, max_pages, in_sitemap, progress, guard=guard, left_out=job["robots"], **opts)
            site = await build_site(domain, pages, guard)
        job["pages"] = pages
        job["site"] = site
        job["status"] = "done"
    except Exception as e:  # noqa: BLE001
        job["status"] = "error"
        job["error"] = str(e)
    finally:
        job["finished"] = asyncio.get_event_loop().time()


def start_job(domain: str, seeds: list[str], max_pages: int, opts: dict | None = None) -> str:
    job_id = uuid.uuid4().hex
    job = {"id": job_id, "status": "running", "done": 0, "total": 0, "pages": None, "site": None, "error": None, "robots": {}}
    _JOBS[job_id] = job
    _prune()
    asyncio.create_task(_run(job, domain, seeds, max_pages, opts))
    return job_id


def get_job(job_id: str):
    job = _JOBS.get(job_id)
    if not job:
        return None
    return {
        "status": job["status"],
        "done": job["done"],
        "total": job["total"],
        "error": job.get("error"),
        # What robots.txt kept out: {skipped, home, named} (crawler.py).
        "robots": job["robots"],
        "pages": job["pages"] if job["status"] == "done" else None,
        "site": job["site"] if job["status"] == "done" else None,
    }
