/**
 * A post image's outcome, written onto its post in the SAVED canvas — so an image that was paid for
 * always lands on its post, even when the canvas that asked for it was reloaded or left meanwhile.
 *
 * Only the node's `image` (and a cleared `imageJob`) changes, through patchFlowNode, which bumps the
 * node's `data.ver` like every write from outside the canvas (lib/flow/merge): an open canvas's
 * older copy cannot put the post back without its image, and the canvas merges the change in field
 * by field, keeping whatever the user typed meanwhile (components/flow/live.ts).
 *
 * A failure is written the same way (an `imageJob` error with the provider's reason), so a canvas
 * opened later says why rather than nothing. The transient queued/running states are never written:
 * they only ever live on the open canvas.
 *
 * Server-only.
 */

import { postImageOf, type PostImage } from "./socialImages";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

export const FLOW_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A canvas node id: what the canvas and AI chat make (n_xxxxxxx), and older canvases' own ids — never a path. */
export const NODE_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

/** The stored post (a social node), or null when the flow or the node is gone or is not a post. */
async function storedPost(flowId: string, nodeId: string): Promise<Obj | null> {
  if (!FLOW_ID_RE.test(flowId) || !NODE_ID_RE.test(nodeId)) return null;
  const { getFlowNode } = await import("./store");
  const found = await getFlowNode(flowId, nodeId).catch(() => null);
  const data = obj(obj(found?.node).data);
  return found?.node && data.kind === "social" ? data : null;
}

/**
 * Put `image` on its post. `replaced`: the image it had before (another file), for cleanup.
 * Not attached: the post (or the whole flow) was deleted meanwhile — the Library still has a copy.
 */
export async function attachImageToPost(flowId: string, nodeId: string, image: PostImage): Promise<{ attached: boolean; replaced: string | null; ver: number | null }> {
  const before = await storedPost(flowId, nodeId);
  if (!before) return { attached: false, replaced: null, ver: null };
  const { patchFlowNode } = await import("./store");
  const saved = await patchFlowNode(flowId, nodeId, { image, imageJob: null }, { renameFlow: false }).catch(() => null);
  if (!saved) return { attached: false, replaced: null, ver: null };
  const node = obj(saved.nodes.find((n) => obj(n).id === nodeId));
  const ver = Number(obj(node.data).ver);
  const previous = postImageOf(before.image);
  return { attached: true, replaced: previous && previous.url !== image.url ? previous.url : null, ver: Number.isFinite(ver) ? ver : null };
}

/** Say on the post why its image was not made (shown with Try again, also after a reload). */
export async function notePostImageFailure(flowId: string, nodeId: string, message: string, specId?: string): Promise<boolean> {
  if (!(await storedPost(flowId, nodeId))) return false;
  const { patchFlowNode } = await import("./store");
  const job = { status: "error", error: message.slice(0, 400), ...(specId ? { specId } : {}) };
  return !!(await patchFlowNode(flowId, nodeId, { imageJob: job }, { renameFlow: false }).catch(() => null));
}

/* ───────────────────────────── what the server is making right now ───────────────────────────── */

const registry = globalThis as typeof globalThis & { __rnPostImagesInFlight?: Map<string, number> };
const inFlight = (): Map<string, number> => (registry.__rnPostImagesInFlight ??= new Map());
const flightKey = (flowId: string, nodeId: string) => `${flowId}:${nodeId}`;

/**
 * Note that an image for this post is being made now; call the returned function when it is done.
 * In memory on purpose: a canvas reloaded mid-run asks this whether its request ever reached the
 * server (a reload can cut a request off before it runs), and after an app restart nothing is being
 * made — exactly what an empty register says.
 */
export function markImageInFlight(flowId: string, nodeId: string): () => void {
  const key = flightKey(flowId, nodeId);
  inFlight().set(key, (inFlight().get(key) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const left = (inFlight().get(key) ?? 1) - 1;
    if (left > 0) inFlight().set(key, left);
    else inFlight().delete(key);
  };
}

export const imageInFlight = (flowId: string, nodeId: string): boolean => (inFlight().get(flightKey(flowId, nodeId)) ?? 0) > 0;

const POST_FILE_RE = /^\/api\/thumbs\/file\?name=(flow(?:%2F|\/)[A-Za-z0-9_-]{1,80}\.(?:png|jpg|webp))$/;

/**
 * Delete a replaced post image's file once nothing in the database refers to it any more (Redo made a
 * new one). Checked with the same scan Storage & cleanup runs, so a duplicated post, another flow
 * or the planner still using it keeps it. The Library keeps its own copy either way.
 */
export async function dropUnusedPostImage(url: string): Promise<boolean> {
  const m = POST_FILE_RE.exec(url);
  if (!m) return false;
  const name = decodeURIComponent(m[1]);
  const { pg } = await import("@/lib/db/pg");
  const db = await pg();
  if (!db) return false;
  const { referencedFiles } = await import("@/lib/cleanup/refs");
  const refs = await referencedFiles(db).catch(() => null);
  if (!refs || refs.names.has(name)) return false;
  const { deleteThumbFile } = await import("@/lib/thumbs/files");
  return deleteThumbFile(name);
}
