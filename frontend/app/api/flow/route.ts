import { type NextRequest, NextResponse } from "next/server";
import { namesProperty } from "@/lib/gsc/resolve";
import { refuse, siteOrNone, siteToRead } from "@/lib/gsc/requestSite";
import { createFlow, deleteFlow, getFlow, getFlowBySeq, listFlows, saveFlow } from "@/lib/flow/store";
import { forgetFlow, recordFlow } from "@/lib/brain/activity";
import type { FlowEdgeRecord, FlowNodeRecord, FlowViewport } from "@/lib/flow/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type CreateFlowBody = {
  property?: string | null;
  name?: string;
};

type SaveFlowBody = {
  id?: string;
  name?: string;
  property?: string | null;
  defaultProperty?: unknown;
  nodes?: unknown;
  edges?: unknown;
  viewport?: FlowViewport | null;
  known?: unknown;
};

/** `{ nodeId: ver }` as the canvas sends it; anything else is "not said" (null). */
function knownOf(value: unknown): Record<string, number> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, number> = {};
  for (const [id, ver] of Object.entries(value as Record<string, unknown>)) {
    if (typeof ver === "number" && Number.isFinite(ver)) out[id] = ver;
  }
  return out;
}

/**
 * GET /api/flow?id=… | ?seq=… → { flow }
 * GET /api/flow[?property=…]  → { flows } — the canvas list.
 *
 * Without a `property` the list is unfiltered, so the index page shows every canvas
 * regardless of which site was selected when it was made. A property the account doesn't
 * have is refused (lib/gsc/requestSite), and never becomes "unfiltered".
 */
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id");
  const seq = req.nextUrl.searchParams.get("seq");
  if (id || seq) {
    const flow = id ? await getFlow(id) : await getFlowBySeq(Number(seq));
    return flow ? NextResponse.json({ flow }) : NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  const property = req.nextUrl.searchParams.get("property");
  if (!namesProperty(property)) return NextResponse.json({ flows: await listFlows() });
  const site = await siteToRead(property);
  if (site.refusal) return refuse(site.refusal, { flows: [] });
  return NextResponse.json({ flows: await listFlows(site.property) });
}

/** POST /api/flow → { flow } — a new, empty canvas, filed under the property named, or none. */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as CreateFlowBody;
  const { property, refused } = await siteOrNone(body.property);
  if (refused) return refused;
  const flow = await createFlow(property, body.name?.trim() || "Untitled flow");
  if (flow) recordFlow(flow);
  return flow ? NextResponse.json({ flow }) : NextResponse.json({ error: "no_db" }, { status: 503 });
}

/**
 * PUT /api/flow → { ok, kept, property } — the canvas autosave (whole document, 2.5s debounce).
 * A malformed nodes/edges payload saves as empty rather than 400ing: the client has
 * already moved on and a rejected autosave would be silently lost anyway.
 *
 * `known` ({ nodeId: ver }, what the canvas last synced) and each node's `data.ver` let the save
 * keep what AI chat or the Planner changed since (lib/flow/merge.ts): `kept` lists those nodes
 * ({ id, ver }), and the canvas reads them again instead of saving its older copy forever.
 *
 * `property` MOVES the document, and its Brain node with it: the canvas sends it only when the
 * user picked one in its property menu, never with a routine autosave (components/flow/autosave.ts).
 * `defaultProperty` files a document that has none and never moves one that has. The answer's
 * `property` is where the document is now. Neither can file it under a property the account
 * doesn't have, but that never stops the save: the work is kept, the document stays where it is,
 * and `notFiled` says why.
 */
export async function PUT(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as SaveFlowBody;
  if (!body.id) return NextResponse.json({ error: "no_id" }, { status: 400 });
  const nodes = Array.isArray(body.nodes) ? (body.nodes as FlowNodeRecord[]) : [];
  const [move, file] = [await siteOrNone(body.property), await siteOrNone(body.defaultProperty)];
  const notFiled = move.refusal ?? file.refusal;
  const saved = await saveFlow({
    id: body.id,
    name: body.name,
    property: move.property ?? null,
    // A move that was refused leaves the document where it is, so it isn't filed anywhere else either.
    defaultProperty: move.refusal ? null : (file.property ?? null),
    nodes,
    edges: Array.isArray(body.edges) ? (body.edges as FlowEdgeRecord[]) : [],
    viewport: body.viewport ?? null,
    known: knownOf(body.known),
  });
  // Gated in the recorder: a save that only moved things around is not remembered, and real
  // edits reach the Brain at most once a minute.
  if (saved) recordFlow(saved);
  return NextResponse.json({
    ok: true,
    kept: saved?.kept ?? [],
    property: saved?.property ?? null,
    ...(notFiled ? { notFiled: { error: notFiled.error, message: `Your work is saved, but the document wasn't moved. ${notFiled.message}` } } : {}),
  });
}

/** DELETE /api/flow?id=… → { ok } */
export async function DELETE(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ error: "no_id" }, { status: 400 });
  await deleteFlow(id);
  await forgetFlow(id);
  return NextResponse.json({ ok: true });
}
