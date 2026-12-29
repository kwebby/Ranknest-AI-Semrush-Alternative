/**
 * GET /api/diagnostics — the Settings → Diagnostics panel.
 *
 * Runs one live probe per subsystem and returns a flat list of checks plus a rolled-up
 * summary (fail > warn > ok). Everything here is deliberately non-fatal: a missing API
 * key is a `warn` with a "how to fix" link, because the app works without it (some tools then show sample data).
 * Only the embedded database can produce a `fail`.
 *
 * Two are subtler than they look:
 *  - the Python crawler is usually `ok` even when it isn't running, because the built-in
 *    crawler covers most sites. It is only a `warn` when something is genuinely blocking
 *    setup and the user has to act (no Python, or a failed install). State is read from
 *    crawler-status.json, written by the launcher.
 *  - the network check is only there when you have opened the app to other addresses,
 *    because there is no sign-in to stop whoever can reach it.
 */

import { NextResponse } from "next/server";
import { envValue } from "@/lib/env-file";
import { pg } from "@/lib/db/pg";
import { PROVIDER_LINKS } from "@/lib/provider-links";
import { getPlan, isPlanSource, PLAN_SOURCE_LABELS } from "@/lib/ai/plans";
// Every state the launcher writes (scripts/launcher/crawler.mjs) and the one reader of its file,
// shared with AI chat's app_status so both say the same thing.
import { readCrawlerStatus } from "@/lib/diagnostics/crawler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

type CheckStatus = "ok" | "warn" | "fail";

type Check = {
  key: string;
  label: string;
  status: CheckStatus;
  detail: string;
  fix?: { text: string; href?: string };
};

export async function GET() {
  const checks: Check[] = [];

  const nodeMajor = Number(process.versions.node.split(".")[0]);
  checks.push({
    key: "node",
    label: "Node runtime",
    status: nodeMajor >= 22 ? "ok" : "warn",
    detail: `Node ${process.versions.node}${nodeMajor >= 22 ? "" : " — 22+ required"}`,
  });

  // The launcher passes the port down, along with any warning it wants shown.
  const port = process.env.SEOFY_DIAG_PORT || process.env.PORT || "?";
  const portWarning = process.env.SEOFY_DIAG_PORT_WARNING || "";
  checks.push({
    key: "server",
    label: "App server",
    status: portWarning ? "warn" : "ok",
    detail: portWarning || `Running on 127.0.0.1:${port}`,
  });

  // A container always listens on every address of its own; compose.yaml decides who can reach that.
  const listen = process.env.RANKNEST_CONTAINER === "1" ? "" : (process.env.RANKNEST_LISTEN ?? "").trim();
  const allowed = (process.env.RANKNEST_ALLOWED_HOSTS ?? "").trim();
  if ((listen && listen !== "127.0.0.1" && listen !== "localhost" && listen !== "::1") || allowed) {
    checks.push({
      key: "network",
      label: "Who can reach this app",
      status: "warn",
      detail: `RanknestAI has no sign-in, and it answers to more than this computer (${[listen && `listening on ${listen}`, allowed && `allowed names: ${allowed}`].filter(Boolean).join(", ")}). Anyone who can reach it can read your data and keys and spend on them.`,
      fix: { text: "Remove RANKNEST_LISTEN and RANKNEST_ALLOWED_HOSTS from .env.local, unless something in front of the app asks people to sign in" },
    });
  }

  try {
    const db = await pg();
    if (db) {
      await db.query("SELECT 1");
      checks.push({
        key: "db",
        label: "Local database (PGlite)",
        status: "ok",
        detail: "Embedded Postgres + pgvector ready",
      });
    } else {
      checks.push({
        key: "db",
        label: "Local database (PGlite)",
        status: "fail",
        detail: "Database unavailable — saved reports, audit history, Knowledge Base and chat memory will not persist",
        // "check disk space" was the old advice and it has never once been the cause.
        // Every occurrence so far was a corrupt pgdata, usually because the data folder
        // sits in iCloud Drive or Dropbox and sync evicted files under the open database.
        // The folder set aside may be the user's only copy of their data (pg() is null on
        // any open failure, not only real corruption), so the name advised here must match no
        // cleanup pattern: it used to be 'pgdata.corrupt-backup', which Storage & cleanup
        // offered as a disposable safety copy. lib/cleanup/disk-targets isSetAsideDatabaseName
        // recognises both and never deletes either.
        fix: {
          text: `Stop RanknestAI and rename the 'pgdata' folder in your data folder to 'RanknestAI-database-set-aside-${new Date().toISOString().slice(0, 10)}' — a fresh database is built on next launch and your API keys are unaffected. Keep that folder: it may be the only copy of your earlier data. If your data folder is in iCloud Drive, Dropbox or OneDrive, move it somewhere unsynced afterwards.`,
        },
      });
    }
  } catch (err) {
    checks.push({
      key: "db",
      label: "Local database (PGlite)",
      status: "fail",
      detail: (err as Error).message?.slice(0, 160) || "init failed",
    });
  }

  const crawlUrl = (await envValue("CRAWL_SERVICE_URL")) || "http://127.0.0.1:8800";
  let crawler: Check | null = null;
  try {
    const res = await fetch(`${crawlUrl}/health`, { signal: AbortSignal.timeout(2500) });
    if (res.ok) {
      crawler = {
        key: "crawler",
        label: "Advanced crawling (Python)",
        status: "ok",
        detail: "crawl4ai is installed and running — JS-rendered crawling enabled.",
      };
    }
  } catch {
    // not running yet — fall through to the built-in-crawler message
  }
  if (!crawler) {
    // null when the launcher has written no status file yet
    const status = readCrawlerStatus();
    // Only the states the user can act on are a warn. Everything else stays ok, because
    // the built-in crawler really does cover most sites.
    switch (status?.state) {
      case "installing":
      case "checking":
        crawler = {
          key: "crawler",
          label: "Advanced crawling (Python)",
          status: "ok",
          detail: "Built-in crawler active. Advanced (JS-rendered) crawling is starting or being installed…",
        };
        break;
      case "needs-python":
        crawler = {
          key: "crawler",
          label: "Advanced crawling (Python)",
          status: "warn",
          detail:
            "Built-in crawler active. Advanced (JS-rendered) crawling needs Python 3.10+, and none was found on this computer — so JS-rendered content, real link positions and the AI extractability checks are unavailable.",
          fix: {
            text: "Install Python, then use Settings → Install advanced crawler",
            href: "https://www.python.org/downloads/",
          },
        };
        break;
      case "declined":
        crawler = {
          key: "crawler",
          label: "Advanced crawling (Python)",
          status: "ok",
          detail:
            `Built-in crawler active. Advanced (JS-rendered) crawling isn't installed.${status.detail && !/^Not installed/.test(status.detail) ? ` ${status.detail}` : " You can install it any time."}`,
          fix: { text: "Settings → Install advanced crawler" },
        };
        break;
      case "unavailable":
      case "failed":
        crawler = {
          key: "crawler",
          label: "Advanced crawling (Python)",
          status: "warn",
          detail: status.detail || "Built-in crawler active. Advanced crawling did not start.",
          fix: { text: "Retry from Settings → Install advanced crawler" },
        };
        break;
      default:
        crawler = {
          key: "crawler",
          label: "Advanced crawling (Python)",
          status: "ok",
          detail:
            "Built-in crawler active — works for most sites. Advanced JS-rendered crawling is optional; set it up from Settings when you want it.",
        };
    }
  }
  checks.push(crawler);

  const dataforseo = (await envValue("DATAFORSEO_USERNAME")) && (await envValue("DATAFORSEO_PASSWORD"));
  checks.push({
    key: "dataforseo",
    label: "DataForSEO API",
    status: dataforseo ? "ok" : "warn",
    detail: dataforseo ? "Configured" : "Not set. Keyword, search result, backlink and competitor tools show sample data until you add it",
    fix: dataforseo
      ? undefined
      : { text: "Add credentials in Settings → API Keys", href: PROVIDER_LINKS.dataforseo },
  });

  const aiKey = (await envValue("OPENAI_API_KEY")) || (await envValue("OPENROUTER_API_KEY"));
  // "Use my ChatGPT plan" / "Use my Claude plan": a ready plan is a configured AI provider, and a
  // chosen plan that is not ready is the thing to fix — whatever keys exist, text AI runs on the
  // plan (it never falls back to a key on its own). Key setups keep the check below unchanged.
  const aiSource = await envValue("AI_PROVIDER");
  if (isPlanSource(aiSource)) {
    const planLabel = PLAN_SOURCE_LABELS[aiSource];
    const state = await getPlan(aiSource)
      .readiness()
      .catch(() => ({ ready: false as const, message: "" }));
    checks.push({
      key: "ai",
      label: `AI provider (${planLabel})`,
      status: state.ready ? "ok" : "warn",
      detail: state.ready
        ? `${planLabel} is ready. It covers text AI only: the knowledge base's semantic search and image generation still need an OpenAI or OpenRouter key${aiKey ? " (one is set)" : ""}.`
        : `${planLabel} is chosen but can't run yet${state.message ? ` — ${state.message}` : ""}. AI features are unavailable until it is ready.`,
      fix: state.ready
        ? undefined
        : {
            text:
              aiSource === "chatgpt"
                ? "Sign in to your ChatGPT plan in Settings → API keys & models, or choose an API key there"
                : "Open Settings → API keys & models to finish setting up your Claude plan, or choose an API key there",
          },
    });
  } else {
    checks.push({
      key: "ai",
      label: "AI provider (OpenAI / OpenRouter)",
      status: aiKey ? "ok" : "warn",
      detail: aiKey
        ? "Configured"
        : "Not set — AI chat, knowledge base, carousels & Brand Voice are unavailable",
      fix: aiKey
        ? undefined
        : {
            text: "Add an OpenAI or OpenRouter key in Settings → API Keys",
            href: PROVIDER_LINKS.openai,
          },
    });
  }

  const google = (await envValue("GOOGLE_CLIENT_ID")) && (await envValue("GOOGLE_CLIENT_SECRET"));
  // Never hardcode this. Google matches the redirect URI as an exact string, so the message has to
  // name the address the app really sends.
  const redirectUri =
    process.env.GSC_REDIRECT_URI ||
    (await envValue("GSC_REDIRECT_URI")) ||
    `${process.env.APP_ORIGIN || (await envValue("APP_ORIGIN")) || `http://localhost:${port}`}/api/gsc/auth/callback`;
  checks.push({
    key: "google",
    label: "Google Search Console",
    status: google ? "ok" : "warn",
    detail: google
      ? "OAuth client configured — connect a property to authorize"
      : "Not set — Reports and Dashboard stay empty until you connect Google",
    fix: google
      ? undefined
      : {
          text: `Create a Google OAuth client with redirect URI ${redirectUri} (exactly, "localhost" not "127.0.0.1") and paste it in Settings`,
          href: PROVIDER_LINKS.google,
        },
  });

  const summary: CheckStatus = checks.some((c) => c.status === "fail")
    ? "fail"
    : checks.some((c) => c.status === "warn")
      ? "warn"
      : "ok";

  return NextResponse.json({ summary, checks, generatedAt: new Date().toISOString() });
}
