import { type NextRequest, NextResponse } from "next/server";
import { selectedPropertyFromCookie } from "@/lib/brain/active";
import { recordFlow } from "@/lib/brain/activity";
import { dbReady } from "@/lib/db/pg";
import { createFlowWithNodes, getFlow, getFlowNode, patchFlowNode } from "@/lib/flow/store";
import type { FlowRecord } from "@/lib/flow/types";
import { refuseCrossSite } from "@/lib/http/sameOrigin";
import { docTitle, isItemId, isUuid, newDocumentNode, parseDocPatch, titleNamesCanvas } from "@/lib/planner/store";
import type { PlannerDocInfo, PlannerDocState } from "@/lib/planner/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Planner documents ARE AI Flow documents. The board stores only a card pointing at a flow and
 * one of its nodes; the text lives in the `flows` row, so the document is in AI Flow's list,
 * in the Brain as a flow, and edits made on either side are the same edits.
 *
 * The writes (POST, PATCH) answer 403 `cross_site` to anything but a same-site JSON request —
 * a document is recorded in the Brain, so no other website may create or change one
 * (lib/http/sameOrigin).
 */

type Obj = Record<string, unknown>;

const asObj = (value: unknown): Obj =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : {};

/** The flow and the one node a card shows, in the shape every response here uses. */
function docState(
  flow: { id: string; seq: number; name: string; property: string | null; updatedAt: string | null },
  node: unknown,
): PlannerDocState {
  const n = asObj(node);
  return {
    exists: !!node,
    flow: { id: flow.id, seq: flow.seq, name: flow.name, property: flow.property, updatedAt: flow.updatedAt ?? "" },
    ...(node ? { node: { id: String(n.id ?? ""), data: asObj(n.data) } } : {}),
  };
}

/**
 * POST /api/planner/doc `{ title? }` → PlannerDocInfo — a new AI Flow document with one
 * document node, filed under the property selected in the header (General when none: unlike
 * AI Flow's own create, this never guesses the first connected site).
 */
export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const title = docTitle(await req.json().catch(() => null));
  const property = await selectedPropertyFromCookie();
  const node = newDocumentNode(title);
  let flow: FlowRecord | null;
  try {
    flow = await createFlowWithNodes(property, title, [node]);
  } catch (err) {
    return NextResponse.json({ error: "db_error", message: (err as Error).message }, { status: 500 });
  }
  if (!flow) return NextResponse.json({ error: "no_db" }, { status: 503 });
  recordFlow(flow);
  return NextResponse.json({ flowId: flow.id, seq: flow.seq, nodeId: node.id, title } satisfies PlannerDocInfo);
}

/**
 * GET /api/planner/doc?flowId=&nodeId= → PlannerDocState. `exists: false` when the flow was
 * deleted in AI Flow (no `flow`) or no longer has that node (`flow` still given).
 */
export async function GET(req: NextRequest) {
  const flowId = req.nextUrl.searchParams.get("flowId");
  const nodeId = req.nextUrl.searchParams.get("nodeId");
  if (!isUuid(flowId) || !isItemId(nodeId)) return NextResponse.json({ error: "bad_id" }, { status: 400 });
  if (!(await dbReady())) return NextResponse.json({ error: "no_db" }, { status: 503 });
  try {
    const found = await getFlowNode(flowId, nodeId);
    if (!found) return NextResponse.json({ exists: false } satisfies PlannerDocState);
    return NextResponse.json(docState(found.flow, found.node));
  } catch (err) {
    return NextResponse.json({ error: "db_error", message: (err as Error).message }, { status: 500 });
  }
}

/**
 * PATCH /api/planner/doc `{ flowId, nodeId, patch }` — merge into that one node's data (the
 * rest of the flow is untouched, and a title renames the flow only while it has no name of its
 * own: titleNamesCanvas). Allowed keys: title,
 * markdown, formatId, formatName, digest, factReport, score, links, platform, contentType, rev;
 * others are ignored. → `{ ok: true, ...PlannerDocState }`, 404 `not_found` when the flow or
 * the node is gone.
 *
 * `ifVer` (the node's `data.ver` the editor's copy is based on) saves only onto that version:
 * when AI chat (or anything else outside this editor) changed the node since, the answer is 409
 * `stale` with the node as it is now, and nothing is written — the overlay merges or asks.
 */
export async function PATCH(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const body = await req.json().catch(() => null);
  const parsed = parseDocPatch(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const rawVer = asObj(body).ifVer;
  const ifVer = typeof rawVer === "number" && Number.isFinite(rawVer) ? rawVer : undefined;
  if (!(await dbReady())) return NextResponse.json({ error: "no_db" }, { status: 503 });
  let flow: FlowRecord | null;
  try {
    const { title } = parsed.patch;
    const before = typeof title === "string" ? await getFlow(parsed.flowId) : null;
    const { names = false, titleWas } = before ? titleNamesCanvas(before, parsed.nodeId, title as string) : {};
    const patch = titleWas === undefined ? parsed.patch : { ...parsed.patch, titleWas };
    flow = await patchFlowNode(parsed.flowId, parsed.nodeId, patch, { renameFlow: names, ...(ifVer === undefined ? {} : { ifVer }) });
    if (!flow && ifVer !== undefined) {
      const found = await getFlowNode(parsed.flowId, parsed.nodeId);
      if (found?.node) return NextResponse.json({ error: "stale", ...docState(found.flow, found.node) }, { status: 409 });
    }
  } catch (err) {
    return NextResponse.json({ error: "db_error", message: (err as Error).message }, { status: 500 });
  }
  if (!flow) return NextResponse.json({ error: "not_found" }, { status: 404 });
  // Gated like AI Flow's own autosave: an 800 ms typing debounce reaches the Brain once a minute.
  recordFlow(flow);
  const node = flow.nodes.find((n) => asObj(n).id === parsed.nodeId) ?? null;
  return NextResponse.json({ ok: true, ...docState(flow, node) });
}
