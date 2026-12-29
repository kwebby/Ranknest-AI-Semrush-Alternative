/**
 * POST /api/ai/runs — start an AI chat turn as a server-side run.
 *   body: StartRunBody (lib/ai/agent/protocol.ts) → { runId, conversationId }
 *   409 { error: "run_active", runId, conversationId } when that conversation already has a run
 *   working: attach to it (GET /api/ai/runs/<runId>/events) instead of starting a second writer.
 *   400 { error: "bad_attachment" } when message.attachments names a file this conversation does
 *   not have (uploaded to another chat, or never uploaded) — nothing starts.
 *   `resume: { runId }` ("Continue where it stopped") continues the conversation's latest
 *   reply when it ended `interrupted`; 409 { error: "not_resumable", reason } otherwise.
 *   A new conversation that names no property is filed under the header picker's selection (the
 *   `rn_property` cookie), when that is one of the user's properties (lib/ai/agent/context.ts).
 *
 * GET /api/ai/runs?active=1[&conversationId=] → { runs: RunSummary[] }
 *   What a reloaded window reattaches to. Without `active`, a conversation's recent runs.
 *
 * Starting a run can spend the user's AI plan or key, so the POST takes JSON from this app's
 * own pages only (refuseCrossSite). The run then belongs to no request: it keeps going when the
 * caller goes away, saves the conversation itself, and ends with Stop (DELETE …/<runId>).
 */

import { type NextRequest, NextResponse } from "next/server";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { listRuns, MAX_MESSAGE_CHARS, RUN_ID_RE, RunConflictError, startRun } from "@/lib/ai/agent/runs";
import { ResumeRefused } from "@/lib/ai/agent/resume";
import { ChatSiteRefused } from "@/lib/ai/agent/context";
import { selectedPropertyFromCookie } from "@/lib/brain/active";
import { CONVERSATION_ID_RE } from "@/lib/ai/agent/conversation";
import { cleanReferences, modelChoiceOk, referencesShapeOk } from "@/lib/ai/agent/validate";
import type { RunSurface, StartRunBody, StartRunResponse } from "@/lib/ai/agent/protocol";
import { attachmentIdsOf, MAX_ATTACHMENTS } from "@/lib/ai/attachments/types";
import { cleanPageContext } from "@/lib/ai/attachments/pageContext";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SURFACES: readonly RunSurface[] = ["chat", "dock", "dashboard", "xmaster"];
const NO_STORE = { "Cache-Control": "no-store" };

const bad = (error: string, message: string, status = 400) => NextResponse.json({ error, message }, { status });

export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  let body: StartRunBody;
  try {
    body = await req.json();
  } catch {
    return bad("invalid_json", "The request wasn't JSON.");
  }
  if (!body || typeof body !== "object") return bad("invalid_body", "The request had no body.");

  const content = body.message?.content;
  // Files uploaded to this conversation (POST /api/ai/uploads), named by id; checked against
  // the conversation's folder when the run starts (startRun → 400 bad_attachment). With files the
  // words may be left out.
  const attachmentIds = attachmentIdsOf(body.message?.attachments);
  if (attachmentIds === null) return bad("bad_attachments", `attachments must be a list of up to ${MAX_ATTACHMENTS} uploaded files.`);
  if (typeof content !== "string" || (!content.trim() && !attachmentIds.length)) return bad("empty", "Type a message first.");
  const pageContext = body.message?.pageContext == null ? null : cleanPageContext(body.message.pageContext);
  if (body.message?.pageContext != null && !pageContext) return bad("bad_page_context", "pageContext needs an in-app href and a title.");
  if (content.length > MAX_MESSAGE_CHARS) return bad("too_long", `That message is too long (over ${MAX_MESSAGE_CHARS.toLocaleString("en-US")} characters).`);
  if (body.conversationId != null && (typeof body.conversationId !== "string" || !CONVERSATION_ID_RE.test(body.conversationId))) {
    return bad("bad_conversation", "That conversation id isn't valid.");
  }
  const surface = SURFACES.includes(body.surface) ? body.surface : "chat";
  const tools = body.tools;
  if (tools != null && tools !== "agent" && tools !== "plain" && !Array.isArray(tools)) return bad("bad_tools", "tools is \"agent\", \"plain\" or a list of tool names.");
  for (const key of ["property", "propertyLabel", "kbProperty"] as const) {
    const v = body[key];
    if (v != null && (typeof v !== "string" || v.length > 500)) return bad(`bad_${key}`, `${key} must be a short string.`);
  }
  // A malformed model or reference list is the caller's mistake: say so, rather than failing
  // inside the run where the user would read a raw TypeError as the answer.
  if (!modelChoiceOk(body.model)) return bad("bad_model", "model is { provider, model } with string values, or null.");
  if (!referencesShapeOk(body.message?.references)) return bad("bad_references", "references must be a list.");
  if (body.resume != null) {
    const runId = (body.resume as { runId?: unknown }).runId;
    if (typeof body.resume !== "object" || typeof runId !== "string" || !RUN_ID_RE.test(runId)) return bad("bad_resume", "resume is { runId } of a run.");
    if (!body.conversationId) return bad("bad_resume", "Continuing a reply needs its conversationId.");
  }

  try {
    // Entries that are not a {type: "tool", name} or {type: "conversation", id} are dropped.
    // The picker's selection, for a new chat sent before the picker had loaded (checked against the
    // user's properties in resolveRunContext; a cookie is the browser's word, not access).
    // (A saved chat keeps its own property; resolveRunContext uses this for a new one only.)
    const selectedProperty = body.property ? null : await selectedPropertyFromCookie();
    const run = await startRun(
      {
        ...body,
        surface,
        message: {
          content,
          references: cleanReferences(body.message.references),
          ...(attachmentIds.length ? { attachments: body.message.attachments } : {}),
          ...(pageContext ? { pageContext } : {}),
        },
      },
      { selectedProperty },
    );
    const res: StartRunResponse = { runId: run.id, conversationId: run.conversationId };
    return NextResponse.json(res, { headers: NO_STORE });
  } catch (err) {
    if ((err as Error)?.name === "AttachmentError") return bad("bad_attachment", (err as Error).message);
    if (err instanceof ResumeRefused || (err as Error)?.name === "ResumeRefused") {
      return NextResponse.json({ error: "not_resumable", reason: (err as ResumeRefused).reason, message: (err as Error).message }, { status: 409 });
    }
    if (err instanceof RunConflictError || (err as Error)?.name === "RunConflictError") {
      return NextResponse.json(
        {
          error: "run_active",
          message: "AI chat is already working on this conversation.",
          runId: (err as RunConflictError).runId,
          conversationId: body.conversationId,
        },
        { status: 409 },
      );
    }
    // The chat's site isn't one the account has, or couldn't be checked: nothing started (resolveRunContext).
    // Only this refusal's own words reach the page.
    if (err instanceof ChatSiteRefused || (err as Error)?.name === "ChatSiteRefused") {
      const { code, message, status } = err as ChatSiteRefused;
      return bad(code, message, status);
    }
    console.error("[ai/runs] could not start a run:", (err as Error).message);
    return NextResponse.json({ error: "start_failed", message: "AI chat couldn't start working on that. Try again." }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const active = params.get("active") === "1" || params.get("active") === "true";
  const conversationId = params.get("conversationId")?.trim() || null;
  if (conversationId && !CONVERSATION_ID_RE.test(conversationId)) return bad("bad_conversation", "That conversation id isn't valid.");
  const runs = await listRuns({ active, conversationId });
  return NextResponse.json({ runs }, { headers: NO_STORE });
}
