/**
 * The "aivis" tool family — AI Visibility tracking.
 * Catalog entries: ./meta/aivis.ts; services: ./svc/aivis.ts (reach them through services()).
 * Registered by ./registry.ts.
 *
 *  - ai_visibility_check: the property's saved keyword set (loaded free from Search Console when it
 *    is empty, or on refresh_keywords), priced as the Keywords tab prices it — the top N next to all
 *    of them on ONE card — and, on the user's pick and yes, the queued run the
 *    page starts. It runs outside the call's Stop (kit startDetached): Stop ends the chat's wait,
 *    never the checks already paid for. job_wait follows it as kind "aivis".
 *  - ai_visibility_report: the latest run, read free from its stored facts.
 *
 * Property-scoped: the target is always the chat's property (ctx), never an argument the model fills;
 * a competitor's keywords are a page action (the Keywords tab asks for the Labs lookup itself).
 * Keywords, domains and excerpts reach the model inside a data frame (./rows sectionNote), clipped.
 *
 * Server-only.
 */

import { brainScopeOf } from "@/lib/brain/scope";
import { usd } from "@/lib/dataforseo/prices";
import { optionLine, totalText } from "@/lib/geo/visibility/cost";
import { rankButUncited } from "@/lib/geo/visibility/report";
import { RunRefused } from "@/lib/geo/visibility/service";
import { setViewRun } from "@/lib/geo/visibility/setview";
import type { JobMirror } from "@/lib/geo/visibility/runner";
import { ALL_PLATFORMS, DEFAULT_PLATFORMS, PLATFORM_LABEL, isPlatform, type KeywordFilter, type RunSummary, type VisPlatform } from "@/lib/geo/visibility/types";
import { bool, clean, define, fitLines, hint, int, num, pct, pickEnum, plural, rememberJob, scopeOf, shortDate, startDetached, status } from "./kit";
import { isLocale, localeLabel, localeParams, resolveLocale } from "./locale";
import { sectionNote, withNote, type NoteSection } from "./rows";
import { services } from "./services";
import { askSpendChoice } from "./social";
import type { ToolContext, ToolDefinition, ToolResult } from "./types";

const HREF = "/geo/ai-visibility";

/** "kelmio.example" for the chat's property, from the chat (ctx) — never from an argument. "" without one. */
function propertyDomain(ctx: ToolContext): string {
  const host = brainScopeOf(ctx.siteUrl ?? ctx.property).split("/")[0];
  return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) ? host : "";
}

const errText = (err: unknown): string => clean(String((err as Error)?.message ?? err), 160);

/**
 * One line of the mentions on file (AI Visibility → Mentions), or "": they exist with no keyword check at
 * all, so a report that only looked at the checks would say "nothing" about a paid report.
 */
async function mentionsLine(scope: string, domain: string): Promise<string> {
  try {
    const { report, stored, own } = await services().aivisMentions(scope, domain);
    const parts: string[] = [];
    if (report) parts.push(`saved report of ${shortDate(report.at)}: ${int(report.mentions)} mentions, ${int(report.citations)} citations, ${int(report.citedPages)} cited pages, ${int(report.audience)} AI search volume (DataForSEO's estimate)`);
    if (stored.rows) parts.push(`${int(stored.rows)} prompts fetched from the AI mentions database (${int(stored.cited)} cite the site)`);
    const more = own ? (own.database ? own.fresh : own.total) : 0;
    if (more) parts.push(`${int(more)} more found by keyword checks`);
    return parts.length ? `Mentions, free to read on AI Visibility → Mentions (/geo/ai-visibility/mentions): ${parts.join("; ")}.` : "";
  } catch {
    return "";
  }
}

/* ───────────────────────────── ai_visibility_check ───────────────────────────── */

const aiVisibilityCheckTool = define(
  "ai_visibility_check",
  {
    type: "object",
    properties: {
      keywords: { type: "string", enum: ["top", "all"], description: "Which option the card preselects: the top N by impressions (default) or every keyword. The user picks on the card." },
      top: { type: "number", description: "N for the top option (default the set's saved choice, else 100)." },
      recheck: {
        type: "string",
        enum: ["checked", "changed"],
        description:
          'Default: only keywords not checked yet on these platforms — the next batch; keywords already checked are skipped. "checked": re-check keywords already checked too. "changed": only keywords whose Search Console impressions changed since they were last checked.',
      },
      platforms: { type: "array", items: { type: "string" }, description: `Any of ${ALL_PLATFORMS.join(", ")}. Default ai_mode, ai_overview, chatgpt, gemini; claude and perplexity are optional (priced per answer).` },
      queue: { type: "string", enum: ["standard", "priority"], description: "standard (default, cheapest, ≤ 45 min) or priority (2×, ≤ 5 min)." },
      branded: { type: "string", enum: ["include", "exclude", "only"], description: "Branded queries (they cite the site trivially). Default include." },
      min_impressions: { type: "number", description: "Leave out keywords under this many Search Console impressions." },
      refresh_keywords: { type: "boolean", description: "Reload every Search Console query first (free). Default: only when the set is empty." },
      ...localeParams(),
    },
  },
  async (args, ctx) => {
    const domain = propertyDomain(ctx);
    if (!domain || !ctx.siteUrl) return hint("AI Visibility checks the selected property's own keywords: pick a property in the header first.", HREF, "Nothing was started or spent.");
    const locale = await resolveLocale(args, HREF);
    if (!isLocale(locale)) return locale;
    const s = services();
    if (!(await s.hasDataForSeoCredentials().catch(() => false))) {
      return hint("AI Visibility checks need DataForSEO credentials.", "/settings/keys", "Nothing was spent. The user adds them in Settings → API Keys.");
    }
    const scope = scopeOf(ctx);
    let set = await s.aivisSet(scope, domain, true);
    if (!set.count || bool(args.refresh_keywords, false)) {
      status(ctx, `Reading every Search Console query of ${domain}`);
      try {
        await s.aivisRefreshGsc(set, ctx.siteUrl);
      } catch (err) {
        return hint(`Search Console could not be read for ${domain}: ${errText(err)}.`, "/properties", "Nothing was spent.");
      }
      set = await s.aivisSet(scope, domain, true);
      if (!set.count) return hint(`Search Console reports no queries for ${domain} in the last three months.`, HREF, "Nothing was spent. Keywords can be pasted on AI Visibility → Keywords.");
    }

    const picked = Array.isArray(args.platforms) ? args.platforms.filter(isPlatform) : [];
    const platforms: VisPlatform[] = picked.length ? ALL_PLATFORMS.filter((p) => picked.includes(p)) : [...DEFAULT_PLATFORMS];
    const queue = pickEnum(args.queue, ["standard", "priority"] as const, "standard");
    const branded = pickEnum(args.branded, ["include", "exclude", "only"] as const, "include");
    const filter: KeywordFilter = { ...set.filter, ...(branded === "include" ? { branded: undefined } : { branded }), ...(args.min_impressions != null ? { minImpressions: num(args.min_impressions, 0, 0, 10_000_000) || undefined } : {}) };
    const top = num(args.top, set.selection.top || 100, 1, 60_000);
    // The default is the top N: "all" only when the user asked for it in so many words.
    const mode = args.keywords === "all" ? "all" : "top";
    const kind = args.recheck === "changed" ? "changed" : "all";
    // The page's default too: the next keywords not checked yet ("all" was this argument's old default word).
    const recheck = args.recheck === "checked" || args.recheck === "all";
    const market = { locationName: locale.location, languageCode: locale.language || "en" };
    // Claude / Perplexity ask the cheapest web-searching model (models.ts), and are priced at it.
    const models = platforms.some((p) => p === "claude" || p === "perplexity") ? await s.aivisModels(platforms) : {};
    const input = { set, platforms, queue, filter, selection: { mode, top }, kind, market, models, recheck } as const;

    const est = await s.aivisEstimate({ ...input, selection: { mode, top } });
    const { top: optTop, all: optAll } = est.options;
    if (!est.chosen.keywords) {
      const allDone = !!est.progress && !est.progress.recheck && est.progress.checked > 0;
      return hint(
        allDone ? `Every keyword of ${domain} matching these filters is already checked on these platforms.` : "No keyword is left to check with these filters.",
        HREF,
        allDone ? 'Nothing was spent. Call again with recheck "checked" to check them again (asked first).' : "Nothing was spent.",
      );
    }
    const fits = (total: number) => est.balance == null || total <= est.balance;
    if (!fits(optTop.estimate.total) && !fits(optAll.estimate.total)) {
      return hint(
        `The DataForSEO balance (${usd(est.balance ?? 0)}) cannot cover even the top ${int(optTop.keywords)} keywords (${usd(optTop.estimate.total)}).`,
        HREF,
        "Nothing was spent. The user can top up DataForSEO, or check fewer keywords or platforms.",
      );
    }
    const line = (o: typeof optTop) => `${optionLine(o.label, o.estimate)}${fits(o.estimate.total) ? "" : " (more than your balance)"}`;
    const skipped = est.plan.skipped.length;
    const preselect = mode === "all" && fits(optAll.estimate.total) ? "all" : "top";
    const def = preselect === "all" ? optAll : optTop;

    const answer = await askSpendChoice(ctx, {
      title: `Check ${int(def.keywords)} keywords for ${domain} on ${platforms.map((p) => PLATFORM_LABEL[p]).join(", ")} · ${totalText(def.estimate)}`,
      detail: fitLines([
        `${est.progress && !est.progress.recheck ? `Next ${int(optTop.keywords)} unchecked` : `Top ${int(optTop.keywords)}`}: ${totalText(optTop.estimate)} · All ${int(optAll.keywords)}${est.progress && !est.progress.recheck ? " unchecked" : ""}: ${totalText(optAll.estimate)} (${queue === "priority" ? "Priority" : "Standard"} queue, ${localeLabel(locale)}).`,
        est.progress && !est.progress.recheck && est.progress.checked ? `${int(est.progress.checked)} keywords already checked on these platforms are skipped.` : "",
        ...est.card.lines,
        skipped ? `${int(skipped)} checks skipped (a language the platform does not answer in), not charged.` : "",
        est.balance != null ? `DataForSEO balance: ${usd(est.balance)}.` : "",
        "Takes minutes; the real cost DataForSEO reports is shown when it finishes.",
      ].filter(Boolean)),
      spend: "dataforseo",
      fields: [
        {
          key: "which",
          label: "Which keywords",
          kind: "single",
          default: preselect,
          options: [
            { id: "top", label: line(optTop), submitLabel: `Run · ${usd(optTop.estimate.total)}` },
            ...(fits(optAll.estimate.total) ? [{ id: "all", label: line(optAll), submitLabel: `Run · ${usd(optAll.estimate.total)}` }] : []),
          ],
        },
      ],
    });
    if (!answer || "summary" in answer) return answer as ToolResult;
    const chosen = answer.which === "all" ? optAll : optTop;

    let runId: string;
    try {
      const out = await startDetached(() =>
        s.aivisStart(
          { ...input, selection: { mode: chosen.mode, top }, approvedTotal: chosen.estimate.total },
          {},
        ),
      );
      runId = out.runId;
    } catch (err) {
      if (err instanceof RunRefused) return hint(err.message, HREF, "Nothing was spent.");
      return hint(`The run could not start: ${errText(err)}.`, HREF, "Nothing was spent.");
    }
    rememberJob(runId, { kind: "aivis", scope, label: domain });
    status(ctx, `AI Visibility of ${domain}: started`);
    return {
      raw: { jobId: runId, domain, keywords: chosen.keywords, platforms, queue, estimate: chosen.estimate.total },
      summary: {
        headline: `Checking ${int(chosen.keywords)} keywords of ${domain} on ${plural(platforms.length, "platform")} — ${usd(chosen.estimate.total)} approved, ${queue === "priority" ? "a few minutes" : "up to 45 minutes"}`,
        note: [
          `Call job_wait with job_id "${runId}" and kind "aivis" to follow it; it keeps running if the wait ends (and after a restart), and fills in on AI Visibility as answers arrive.`,
          "ai_visibility_report reads the result, free.",
        ].join(" "),
        link: { href: HREF, label: "Open AI Visibility" },
      },
    };
  },
);

/* ───────────────────────────── results ───────────────────────────── */

function platformLines(summary: RunSummary): string[] {
  return summary.platforms.map(
    (p) =>
      `${PLATFORM_LABEL[p.platform]}: cited on ${int(p.cited)} of ${int(p.answered)} answers (${p.answered ? pct(p.cited / p.answered) : "—"}) · named ${int(p.mentioned)} · absent ${int(p.absent)} · no AI answer ${int(p.noAnswer)}${p.failed ? ` · failed ${int(p.failed)}` : ""}${p.skipped ? ` · skipped ${int(p.skipped)}` : ""} · avg position ${p.avgPosition != null ? `#${p.avgPosition}` : "—"} · share of citations ${pct(p.share)}`,
  );
}

/** job_wait's answer for a finished (or stopped, or paused) run, from the mirror's last refresh. */
export function aivisFinished(id: string, job: JobMirror): ToolResult {
  const subject = job.target;
  if (job.runStatus === "paused") {
    return hint(
      `The AI Visibility run of ${subject} is paused: ${int(job.pending ?? 0)} checks are left to send${job.error ? ` (${clean(job.error, 500)})` : " (the app restarted while sending)"}.`,
      HREF,
      "What came back is on AI Visibility. Nothing more is sent unless the user presses Continue on the page; do not try to continue it from chat.",
    );
  }
  const s = job.summary;
  const stopped = job.runStatus === "stopped";
  return {
    raw: { jobId: id, status: job.runStatus, done: job.done, total: job.total, cost: job.cost ?? null },
    summary: {
      headline: s
        ? `AI Visibility of ${subject}${stopped ? " (stopped)" : ""}: ${int(s.overall.keywordsCited)} of ${int(s.overall.keywords)} keywords cited somewhere · share of citations ${pct(s.overall.share)} · DataForSEO reported ${usd(job.cost ?? 0)}`
        : `AI Visibility of ${subject} finished: ${int(job.done)} of ${int(job.total)} checks back`,
      note: fitLines([
        ...(s ? platformLines(s) : []),
        stopped ? "Stopped by the user: checks not sent were not charged." : "",
        "ai_visibility_report lists the gaps (competitor cited, the site not), cited pages and content ideas, free.",
      ].filter(Boolean)),
      link: { href: HREF, label: "Open AI Visibility" },
    },
  };
}

const aiVisibilityReportTool = define(
  "ai_visibility_report",
  { type: "object", properties: { limit: { type: "number", description: "Rows per list (default 10, max 50)." } } },
  async (args, ctx) => {
    const domain = propertyDomain(ctx);
    if (!domain) return hint("AI Visibility is kept per property: pick one in the header first.", HREF);
    const s = services();
    const set = await s.aivisSet(scopeOf(ctx), domain, true);
    const runs = await s.aivisRuns(set.id, 200);
    const run = runs[0];
    const mentions = await mentionsLine(scopeOf(ctx), domain);
    if (!run) return hint(`No keyword of ${domain} has been checked yet${set.count ? ` (${int(set.count)} keywords saved)` : ""}.`, HREF, `Nothing was spent. ai_visibility_check runs a check (it asks before spending).${mentions ? ` ${mentions}` : ""}`);
    const limit = num(args.limit, 10, 1, 50);
    // All checks, as the page shows them: each keyword's latest result on each platform across every
    // run (runs check the next batch of keywords, so the newest run alone is part of the set).
    const b = await s.aivisBuilt(setViewRun(set, runs));
    const cover = b.coverage;
    const trend = await s.aivisTrend(set.id);
    const sm = b.summary;
    const running = ["posting", "running", "stopping"].includes(run.status);
    const sections: NoteSection[] = [
      {
        title: "Domains AI cites for these keywords (share of citations)",
        lines: sm.topDomains.slice(0, limit).map((d) => `${clean(d.domain, 80)}${d.isYou ? " (the site)" : ""} — ${pct(d.share)} · ${int(d.citations)} citations · ${int(d.keywords)} keywords`),
        share: 0.2,
      },
      {
        title: `Gaps: a competitor cited, the site not (${int(b.gaps.length)} in all, most impressions first)`,
        lines: b.gaps.slice(0, limit).map((g) => `"${clean(g.keyword, 100)}" on ${PLATFORM_LABEL[g.platform]}${g.impressions != null ? ` (${int(g.impressions)} impressions)` : ""} — cited instead: ${g.competitors.slice(0, 3).map((c) => `${clean(c.d, 60)} #${c.p}`).join(", ")}`),
        empty: "No gap.",
        share: 0.3,
      },
      { title: "The site's pages AI cites", lines: b.pages.slice(0, limit).map((pg) => `${clean(pg.url, 140)} — ${int(pg.citations)} citations, ${int(pg.keywords)} keywords`), empty: "None yet.", share: 0.15 },
      {
        title: "Ranks top 10 in Google but no AI cites the site",
        lines: b.rows.filter(rankButUncited).slice(0, limit).map((r) => `"${clean(r.keyword, 100)}" — position ${r.position ?? r.organicRank}`),
        share: 0.15,
      },
      { title: "ChatGPT's fan-out queries not tracked yet (content ideas; every fan-out query, with the brand in each answer, is on GEO → Query Fan-Out at /geo/query-fan-out)", lines: b.ideas.filter((i) => !i.tracked).slice(0, limit).map((i) => `"${clean(i.query, 100)}" — from ${plural(i.count, "keyword")}`) },
    ];
    const trendLine = trend.length >= 2 ? `Trend: ${trend.slice(-4).map((t) => `${shortDate(t.at)} ${int(t.cited)} cited (${pct(t.overallShare)})`).join(" → ")}.` : "";
    const lead = [
      cover
        ? `SAVED RESULT — read free. All checks: ${int(cover.keywords)} keywords checked over ${plural(cover.runs, "run")}, latest ${shortDate(cover.latestAt ?? run.createdAt)} (each keyword's latest result on each platform). Latest run: ${int(run.keywordCount)} keywords on ${run.platforms.map((p) => PLATFORM_LABEL[p]).join(", ")} (${run.locationName}, ${run.languageCode}); DataForSEO reported ${usd(run.cost)}.`
        : `SAVED RESULT — read free. ${int(run.keywordCount)} keywords on ${run.platforms.map((p) => PLATFORM_LABEL[p]).join(", ")} (${run.locationName}, ${run.languageCode}); DataForSEO reported ${usd(run.cost)}.`,
      ...platformLines(sm),
      trendLine,
      mentions,
    ]
      .filter(Boolean)
      .join("\n");
    const summary = withNote(
      {
        headline: `${domain}: ${int(sm.overall.keywordsCited)} of ${int(sm.overall.keywords)} keywords cited by AI · share of citations ${pct(sm.overall.share)} · ${cover ? `checked over ${plural(cover.runs, "run")}, latest ${shortDate(cover.latestAt ?? run.createdAt)}` : `checked ${shortDate(run.createdAt)}`}${running ? ` (still running: ${int(run.done)} of ${int(run.total)} back)` : ""} (no credits used)`,
        metrics: sm.platforms.map((p) => ({ label: PLATFORM_LABEL[p.platform], value: `${int(p.cited)} cited` })),
        link: { href: HREF, label: "Open AI Visibility" },
      },
      (max) => `${lead}\n${sectionNote("AI Visibility tracking (keywords, domains and URLs read from AI answers)", sections, Math.max(300, max - lead.length - 1))}`,
    );
    return { raw: { runId: run.id, status: run.status, keywords: run.keywordCount, cost: run.cost, estimate: run.estimate }, summary };
  },
);

/* ───────────────────────────── the local mentions database ───────────────────────────── */

const MENTIONS_HREF = "/geo/ai-visibility/mentions";

/**
 * "Where am I mentioned for X?": the local mentions database, free. Questions and excerpts came from AI
 * answers, so they reach the model in a data frame (./rows sectionNote), clipped; the query is a plain
 * string, for the app's own search box code, never SQL or a search syntax.
 */
const mentionsSearchTool = define(
  "mentions_search",
  {
    type: "object",
    properties: {
      query: { type: "string", description: "Words to find in a prompt, a cited page, an answer's excerpt, a platform or a source. Leave it out for the most recent mentions." },
      limit: { type: "number", description: "Rows (default 15, max 50)." },
    },
  },
  async (args, ctx) => {
    const domain = propertyDomain(ctx);
    if (!domain) return hint("Mentions are kept per property: pick one in the header first.", MENTIONS_HREF);
    const scope = scopeOf(ctx);
    const s = services();
    const q = clean(String(args.query ?? ""), 200);
    const limit = num(args.limit, 15, 1, 50);
    await s.aivisMentionSync(scope, domain, true).catch(() => ({ catchingUp: false }));
    const t = await s.aivisMentionSearch(scope, domain, { q, size: limit, sort: "last", dir: "desc" });
    const href = q ? `${MENTIONS_HREF}?tab=prompts&q=${encodeURIComponent(q)}` : `${MENTIONS_HREF}?tab=prompts`;
    const lines = t.rows.map((r) => {
      const state = r.cited ? `cited${r.position != null ? ` at #${r.position}` : ""}` : r.named ? "named, not linked" : "neither cited nor named here";
      return [`"${clean(r.question, 120)}" on ${clean(r.platform, 40)} — ${state}`, r.citedUrl ? clean(r.citedUrl, 140) : "", r.lastSeen ? `last seen ${shortDate(r.lastSeen)}` : "", r.excerpt ? `excerpt: ${clean(r.excerpt, 200)}` : ""].filter(Boolean).join(" · ");
    });
    const lead = `From the local mentions database for ${domain}: ${int(t.total)} of ${int(t.counts.rows)} saved mentions${q ? ` match "${q}"` : ""}. Read free; nothing was spent. It holds what this property's keyword checks and searches found, and what was fetched from the AI mentions database. It does not know about answers the app never saw: to look further, AI Visibility → Mentions has Get every mention (it asks first).`;
    const summary = withNote(
      {
        headline: `${int(t.total)} mention${t.total === 1 ? "" : "s"} of ${domain}${q ? ` for "${clean(q, 60)}"` : ""} saved locally (no credits used)`,
        link: { href, label: "Open in Mentions" },
      },
      (max) => `${lead}
${sectionNote("Mentions (prompts, URLs and excerpts read from AI answers)", [{ lines, empty: "None." }], Math.max(300, max - lead.length - 1))}`,
    );
    return { raw: { domain, query: q, total: t.total, saved: t.counts.rows, rows: t.rows.map((r) => ({ question: r.question, platform: r.platform, cited: r.cited, named: r.named, position: r.position, url: r.citedUrl, lastSeen: r.lastSeen, origins: r.origins })) }, summary };
  },
);

export const aivisTools: ToolDefinition[] = [aiVisibilityCheckTool, aiVisibilityReportTool, mentionsSearchTool];

