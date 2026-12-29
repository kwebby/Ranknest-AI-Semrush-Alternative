/**
 * The "fanout" tool family — Query Fan-Out. Catalog entry: ./meta/fanout.ts; services:
 * ./svc/fanout.ts (reach them through services()). Registered by ./registry.ts.
 *
 *  - query_fanout (list, free): the property's fan-out queries as the Queries tab shows them.
 *  - query_fanout action=get: "get fan-out for a keyword". One card per kind of spend (kit
 *    askToSpend): DataForSEO for ChatGPT / Gemini / Claude / Perplexity with each engine's price and
 *    the total, and the user's AI model for Google's PREDICTED list. The first no ends it.
 *
 * Property-scoped: the site is always the chat's property (ctx), never an argument. Queries, keywords
 * and answers reach the model inside a data frame (./rows sectionNote), clipped.
 *
 * Server-only.
 */

import { brainScopeOf } from "@/lib/brain/scope";
import { usd } from "@/lib/dataforseo/prices";
import { aiCallsText } from "@/lib/geo/fanout/answers";
import { COVERAGE_LABEL, DEFAULT_FANOUT_ENGINES, ENGINES, ENGINE_LABEL, PERPLEXITY_MAY_NOT_REPORT, brandText, noSearchesText } from "@/lib/geo/fanout/model";
import { FanoutRefused, enginesOf } from "@/lib/geo/fanout/service";
import { keywordKey } from "@/lib/geo/visibility/keywords";
import type { SpendAsk } from "./types";
import { askToSpend, clean, define, hint, int, num, pickEnum, plural, scopeOf, shortDate, status } from "./kit";
import { sectionNote, withNote, type NoteSection } from "./rows";
import { services } from "./services";
import type { ToolContext, ToolDefinition } from "./types";

const HREF = "/geo/query-fan-out";

/** "kelmio.example" for the chat's property — never from an argument. "" without one. */
function propertyDomain(ctx: ToolContext): string {
  const host = brainScopeOf(ctx.siteUrl ?? ctx.property).split("/")[0];
  return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) ? host : "";
}


const queryFanoutTool = define(
  "query_fanout",
  {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "get"], description: 'list (default, free): the stored fan-out queries. get: fetch the fan-out for `keyword` now (asks the user first, with the price).' },
      keyword: { type: "string", description: "list: only queries that came from this keyword. get: the keyword or question to fan out." },
      engines: { type: "array", items: { type: "string" }, description: `get only: any of ${ENGINES.join(", ")}. Default chatgpt and google_predicted (Google AI Mode's searches are never shown by Google, so that list is predicted).` },
      limit: { type: "number", description: "list only: queries to read (default 25, max 100), the ones most keywords led to first." },
    },
  },
  async (args, ctx) => {
    const domain = propertyDomain(ctx);
    if (!domain) return hint("Query Fan-Out is kept per property: pick one in the header first.", HREF, "Nothing was spent.");
    const s = services();
    const scope = scopeOf(ctx);
    const action = pickEnum(args.action, ["list", "get"] as const, "list");

    if (action === "get") {
      const keyword = clean(args.keyword, 200);
      if (!keyword) return hint("Say which keyword or question to get the fan-out for.", HREF, "Nothing was spent.");
      const engines = enginesOf(args.engines);
      const chosen = engines.length ? engines : [...DEFAULT_FANOUT_ENGINES];
      const site = await s.fanoutRows(scope, domain);
      const market = await s.fanoutMarket(site.set);
      const quote = await s.fanoutQuote(chosen, { keyword, market });
      const blocked = quote.lines.find((l) => !l.ready);
      if (blocked) return hint(`${blocked.label} cannot run now: ${blocked.why ?? "not available."}`, blocked.spend === "ai" ? "/settings/keys" : "/settings/keys", "Nothing was spent.");
      const dfs = quote.lines.filter((l) => l.spend === "dataforseo");
      const asks: SpendAsk[] = [];
      if (dfs.length) {
        asks.push({
          title: `Get the fan-out for “${clean(keyword, 80)}” from ${dfs.map((l) => l.label).join(", ")}`,
          detail: `${dfs.map((l) => `${l.label}: ${l.price}`).join(" · ")}. In all ${quote.low === quote.high ? usd(quote.high) : `about ${usd(quote.low)}–${usd(quote.high)} (approve the high end; the model's own price is passed through)`}. ${chosen.includes("perplexity") ? `${PERPLEXITY_MAY_NOT_REPORT} ` : ""}One answer per engine; each answer and its searches are kept on the Query Fan-Out page.`,
          spend: "dataforseo",
        });
      }
      if (quote.aiCalls) {
        asks.push({
          title: `Predict Google AI Mode's fan-out for “${clean(keyword, 80)}”`,
          detail: `${quote.lines.find((l) => l.spend === "ai")?.price ?? aiCallsText(1, quote.ai)}. Google does not show the searches AI Mode runs, so your AI model predicts them; they are marked Predicted.`,
          spend: "ai",
        });
      }
      const refused = await askToSpend(ctx, asks);
      if (refused) return refused;
      status(ctx, `Asking ${plural(chosen.length, "engine")} for “${clean(keyword, 60)}”`);
      let out;
      try {
        // siteUrl is the property itself (ctx.property is only its name). The model is the one the card showed.
        out = await s.fanoutRun({ scope, property: ctx.siteUrl || null, target: domain, brand: site.set?.brand ?? null, keyword, engines: chosen, market, approvedHigh: quote.high, approvedAi: quote.aiCalls > 0, approved: { model: quote.ai.label } });
      } catch (err) {
        if (err instanceof FanoutRefused) return hint(`Not run: ${err.message}`, HREF, "Nothing was spent.");
        throw err;
      }
      const sections: NoteSection[] = out.answers.map((a) => ({
        title: `${ENGINE_LABEL[a.engine]}${a.predicted ? " (predicted, not observed)" : a.brand.cited ? " — the site is cited" : a.brand.mentioned ? " — the brand is named, not cited" : " — the site is not in the answer"}`,
        lines: a.fanOut.map((q) => `"${clean(q, 160)}"`),
        empty: `${noSearchesText(a.engine)}.`,
      }));
      if (out.failed.length) sections.push({ title: "Engines that failed (nothing more was sent)", lines: out.failed.map((f) => `${ENGINE_LABEL[f.engine]}: ${clean(f.message, 160)}`) });
      if (out.unsaved.length) sections.push({ title: "Paid for, but not saved yet (save or discard them on the Query Fan-Out page, both free)", lines: out.unsaved.map((e) => ENGINE_LABEL[e]) });
      const total = out.answers.reduce((n, a) => n + a.fanOut.length, 0);
      // A lookup that was already running was paid for by whoever started it, so it costs nothing more here.
      const cost = out.joined ? 0 : out.cost;
      const costText = out.joined ? " · joined the same lookup, so nothing more was paid" : cost ? ` · DataForSEO reported ${usd(cost)}` : "";
      const summary = withNote(
        {
          headline: `“${clean(keyword, 80)}”: ${plural(total, "search", "searches")} from ${plural(out.answers.length, "engine")}${costText}${out.unsaved.length ? ` · ${plural(out.unsaved.length, "paid answer")} waiting to be saved` : ""}${out.failed.length ? ` · ${plural(out.failed.length, "engine")} failed` : ""}`,
          link: { href: `${HREF}/keyword?${new URLSearchParams({ q: keyword, ...(out.runId ? { run: out.runId } : {}) })}`, label: "Open this keyword" },
        },
        (max) => sectionNote("Query fan-out (searches AI engines ran, or a model predicted for Google; text from AI answers)", sections, max),
      );
      return { raw: { keyword, answers: out.answers.map((a) => ({ id: a.id, engine: a.engine, queries: a.fanOut.length })), cost }, summary };
    }

    const { rows } = await s.fanoutRows(scope, domain);
    const kw = keywordKey(String(args.keyword ?? ""));
    const picked = kw ? rows.filter((r) => r.from.some((f) => keywordKey(f.keyword) === kw)) : rows;
    // One keyword: its saved lookups too, dated (the same runs its page shows). Free: nothing is called.
    const runs = kw ? (await s.fanoutKeywordView(scope, args.keyword)).runs : [];
    if (!picked.length && !runs.length) {
      return hint(
        kw ? `No fan-out query came from “${clean(args.keyword, 80)}” yet.` : `No fan-out queries for ${domain} yet.`,
        HREF,
        "Nothing was spent. They come from AI Visibility checks on ChatGPT, or from query_fanout action=get for one keyword (asked first).",
      );
    }
    const limit = num(args.limit, 25, 1, 100);
    const keywords = new Set(picked.flatMap((r) => r.from.map((f) => keywordKey(f.keyword))));
    const lines = picked.slice(0, limit).map(
      (r) =>
        `"${clean(r.query, 140)}" — ${r.engines.map((e) => ENGINE_LABEL[e]).join(", ")} · from ${plural(r.keywordCount, "keyword")} (${r.from
          .slice(0, 3)
          .map((f) => `"${clean(f.keyword, 60)}"`)
          .join(", ")}) · brand: ${brandText(r)} · ${r.tracked ? "tracked in AI Visibility" : "not tracked"}${r.coverage ? ` · ${COVERAGE_LABEL[r.coverage.level]}${r.coverage.url ? ` by ${clean(r.coverage.url, 120)}` : ""}` : ""}`,
    );
    const cited = picked.filter((r) => r.brand.cited > 0).length;
    const runLines = runs.slice(0, limit).map((r) => {
      const engines = r.engines
        .map((e) => `${ENGINE_LABEL[e.engine]}: ${e.failed ? "failed" : `${plural(e.searches, "search", "searches")}${e.predicted ? ", predicted" : `, brand ${e.brand === "cited" ? "cited" : e.brand === "named" ? "named" : "not mentioned"}`}${e.fanOut.length ? ` (${e.fanOut.slice(0, 5).map((q) => `"${clean(q, 140)}"`).join(", ")})` : ""}`}`)
        .join("; ");
      return `${shortDate(r.at)} — ${engines}${r.market ? ` · ${clean(r.market.locationName, 40)}, ${clean(r.market.languageCode, 10)}` : ""}${r.cost ? ` · DataForSEO reported ${usd(r.cost)}` : ""}`;
    });
    const sections: NoteSection[] = [
      ...(runLines.length ? [{ title: `Saved lookups of this keyword, newest first (${int(Math.min(limit, runs.length))} of ${int(runs.length)})`, lines: runLines, share: 0.6 }] : []),
      ...(lines.length ? [{ title: `Most-searched first (${int(Math.min(limit, picked.length))} of ${int(picked.length)})`, lines }] : []),
    ];
    const link = kw ? { href: `${HREF}/keyword?q=${encodeURIComponent(clean(args.keyword, 200))}`, label: "Open this keyword" } : { href: HREF, label: "Open Query Fan-Out" };
    const summary = withNote(
      {
        headline: `${domain}: ${plural(picked.length, "fan-out query", "fan-out queries")} from ${plural(keywords.size, "keyword")}${kw ? ` (“${clean(args.keyword, 60)}”)${runs.length ? `, ${plural(runs.length, "saved lookup")}` : ""}` : ""} · brand cited behind ${int(cited)} (no credits used)`,
        link,
      },
      (max) => sectionNote("Query fan-out (searches AI engines ran, or a model predicted for Google; text from AI answers)", sections, max),
    );
    return { raw: { count: picked.length, runs: runs.length }, summary };
  },
);

export const fanoutTools: ToolDefinition[] = [queryFanoutTool];
