import { type NextRequest, NextResponse } from "next/server";
import { CSV_BOM, CSV_MIME, csvCell, type CsvRow } from "@/lib/csv";
import { MENTION_CSV_HEADERS, mentionCsvRow } from "@/lib/geo/mentions/csv";
import { contextSet, failure, trackContext } from "@/lib/geo/visibility/http";
import { exportMentions } from "@/lib/geo/visibility/findings";
import type { MergedPrompt } from "@/lib/geo/visibility/mentions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const line = (row: CsvRow): string => `${row.map(csvCell).join(",")}\r\n`;

/** What `format=json` answers at most: it is for what the page builds in memory (Sheets, the LLM prompt). */
const JSON_MAX = 10_000;

/**
 * GET /api/geo/ai-visibility/track/mentions/export?property=…&target=…&family=&q=&report=&sort=&dir=&cited=own&format=csv|json&limit=
 *
 * Every row of the Mentions table, in its order, free. `csv` streams the file a batch at a time with no
 * cap, so a whole local database downloads while the app stays usable. `json` answers the first `limit`
 * rows (at most 10,000) and how many there are in all, for a page that says when it holds only part.
 */
export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  let rows: AsyncGenerator<{ rows: MergedPrompt[]; total: number }, void, void>;
  let first: IteratorResult<{ rows: MergedPrompt[]; total: number }, void>;
  let target: string;
  try {
    const ctx = await trackContext({ property: p.get("property"), target: p.get("target") }, { change: false });
    const set = await contextSet(ctx);
    target = set?.target ?? (ctx.own ? ctx.ownTarget : ctx.target);
    const family = p.get("family");
    const opts = { family: family === "google" || family === "chatgpt" ? family : "all", sort: p.get("sort") ?? undefined, dir: p.get("dir") ?? undefined, reportId: p.get("report"), q: p.get("q"), ownCited: p.get("cited") === "own" } as const;
    rows = exportMentions(ctx.scope, target, opts);
    // The first batch before any byte goes out: a database that can't answer is still a proper error.
    first = await rows.next();
    if (p.get("format") === "json") {
      const limit = Math.min(JSON_MAX, Math.max(1, Number(p.get("limit")) || JSON_MAX));
      const out: MergedPrompt[] = [];
      let total = 0;
      for (let step = first; !step.done; step = await rows.next()) {
        total = step.value.total;
        out.push(...step.value.rows);
        if (out.length >= limit) break;
      }
      await rows.return();
      return NextResponse.json({ target, total, rows: out.slice(0, limit) });
    }
  } catch (err) {
    return failure(err);
  }

  const encoder = new TextEncoder();
  let opened = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!opened) {
          opened = true;
          controller.enqueue(encoder.encode(CSV_BOM + line(MENTION_CSV_HEADERS)));
          if (!first.done) controller.enqueue(encoder.encode(first.value.rows.map((r) => line(mentionCsvRow(r))).join("")));
          if (first.done) controller.close();
          return;
        }
        const step = await rows.next();
        if (step.done) {
          controller.close();
          return;
        }
        controller.enqueue(encoder.encode(step.value.rows.map((r) => line(mentionCsvRow(r))).join("")));
      } catch (err) {
        controller.error(err);
      }
    },
    async cancel() {
      await rows.return();
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": CSV_MIME,
      "Content-Disposition": `attachment; filename="ai-visibility-mentions-${target.replace(/[^a-z0-9.-]/gi, "")}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
