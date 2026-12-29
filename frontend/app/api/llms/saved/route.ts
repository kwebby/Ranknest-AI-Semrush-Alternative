import { NextResponse, type NextRequest } from "next/server";
import { siteOrNone } from "@/lib/gsc/requestSite";
import { generateLlmsDoc } from "@/lib/llms/generate";
import { ensureLlmsScheduler } from "@/lib/llms/scheduler";
import { llmsBrandSite } from "@/lib/llms/site";
import {
  getLlmsEntry,
  getLlmsRecord,
  listLlmsSaved,
  llmsScope,
  saveLlmsDoc,
  setLlmsSchedule,
} from "@/lib/llms/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Saved llms.txt files.
 *
 *   GET    ?           → one card per domain (newest run)
 *   GET    ?id=…       → the full stored doc, for preview and download
 *   POST   {domain, daily}      → toggle the daily refresh
 *   POST   {id, action:"sync"}  → regenerate now, reusing the original input
 *
 * A sync with AI summaries writes them with the saved file's own brand. That property still has to be
 * the account's (lib/gsc/requestSite), which is checked before anything is read or spent.
 *
 * The GET also arms the daily scheduler, which is why opening the tool is enough to make
 * scheduled refreshes start happening.
 */
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id");
  if (id) {
    const record = await getLlmsRecord(id);
    if (!record) return NextResponse.json({ found: false });
    return NextResponse.json({
      found: true,
      doc: record.doc,
      input: record.input,
      schedule: record.schedule,
    });
  }

  ensureLlmsScheduler();
  return NextResponse.json({ files: await listLlmsSaved() });
}

export async function POST(req: NextRequest) {
  let body: { domain?: unknown; daily?: unknown; id?: unknown; action?: unknown } = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  // Regenerate one saved file with its original settings.
  if (body.action === "sync") {
    const id = String(body.id ?? "");
    const entry = id ? await getLlmsEntry(id) : null;
    const record = entry?.record;
    if (!entry || !record?.input) return NextResponse.json({ error: "not_found" }, { status: 404 });
    if (record.input.useAi) {
      const { refused } = await siteOrNone(llmsBrandSite(record.input));
      if (refused) return refused;
    }
    try {
      const doc = await generateLlmsDoc(record.input);
      // A refresh stays in the Brain the doc lives in, whichever property is selected now.
      const savedId = await saveLlmsDoc(
        doc,
        record.input,
        { lastRunAt: new Date().toISOString() },
        { scope: llmsScope(record.input, entry.scope) },
      );
      return NextResponse.json({ ok: true, id: savedId, doc });
    } catch (err) {
      return NextResponse.json(
        { error: (err as Error).message || "generate_failed" },
        { status: 500 },
      );
    }
  }

  const domain = String(body.domain ?? "").trim();
  if (!domain || typeof body.daily !== "boolean") {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const ok = await setLlmsSchedule(domain, body.daily);
  if (ok) ensureLlmsScheduler();
  return NextResponse.json({ ok });
}
