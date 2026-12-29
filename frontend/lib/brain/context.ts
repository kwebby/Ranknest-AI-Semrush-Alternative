/**
 * The Brain as chat context — what AI chat is told about the user's own history on EVERY turn.
 *
 * Two parts, because they answer different questions:
 *
 *   1. RELEVANT — what the user has done that bears on this message. Hits from the Brain's
 *      KB namespace (brain:<scope>) — meaning plus keywords with an embeddings key, keywords
 *      alone without one (run summaries are indexed there either way, lib/brain/ingest)
 *      — topped up with lexical matches over the graph itself. Lexical matching is any-word: a
 *      chat message is a sentence, and requiring every word matched nothing real.
 *   2. RECENT — the last few things they did, regardless of the message. This is what makes
 *      "continue", "what next?" or "use what I found earlier" work.
 *
 * ONE BRAIN ONLY. Each property has its own Brain (./scope); a chat reads the Brain of the
 * property it is about and nothing else — not another site's, not General's. An agency's
 * client-A numbers can never surface in a chat about client B.
 *
 * BOUNDED IN TIME. One embedding call, raced against a short timeout; on a slow or stalled
 * network the turn proceeds with recent activity only rather than hanging before the model.
 *
 * The current conversation and the tool calls it made are excluded — they are already in the
 * prompt. Never throws; an empty string means there is nothing to say.
 *
 * Server-only.
 */

import { pg } from "@/lib/db/pg";
import { nodeIdFor } from "./normalize";
import { BRAIN_KIND_LABEL } from "./labels";
import { ensureScopesMigrated } from "./migrate";
import { searchKnowledgeBase } from "@/lib/kb/retrieve";
import { brainKbNamespace, GENERAL_SCOPE } from "./scope";
import { searchBrain } from "./search";
import { BRAIN_RUN_KINDS, type BrainNodeKind } from "./types";

const LIMIT = 2600;
const RECENT = 8;
const RELEVANT = 4;
/** The whole context budget, including the embedding round-trip. */
const TIMEOUT_MS = 1500;

/** Server-side labels, shared with the Brain tools. */
const LABEL = BRAIN_KIND_LABEL;

const ago = (value: unknown): string => {
  const t = value instanceof Date ? value.getTime() : Date.parse(String(value));
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400 * 2) return `${Math.round(s / 3600)}h ago`;
  if (s < 86400 * 60) return `${Math.round(s / 86400)}d ago`;
  return new Date(t).toISOString().slice(0, 10);
};

/**
 * One line that can never close (or open) the wrapper the prompt puts around this block. Every
 * angle bracket becomes a look-alike — removing just the tag is not enough, a nested
 * "</brain_</brain_history>history>" rebuilds it after one pass.
 */
export const neutralise = (text: unknown): string => String(text ?? "").replace(/</g, "‹").replace(/>/g, "›");

const oneLine = (text: unknown, max: number): string => {
  const flat = neutralise(text)
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trim()}…` : flat;
};

const withTimeout = <T,>(work: Promise<T>, ms: number, fallback: T): Promise<T> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    work.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });

export interface BrainContextOptions {
  conversationId?: string | null;
  /** The Brain this chat reads (brainScopeOf of its property; "" = General). */
  scope?: string;
}

export async function brainContextFor(message: string, opts: BrainContextOptions = {}): Promise<string> {
  try {
    const db = await pg();
    if (!db) return "";
    await withTimeout(ensureScopesMigrated(), 20_000, undefined);
    // Chat may be the first thing a user opens after upgrading; keep its memory current too.
    void import("./backfill").then((m) => m.ensureExtractorCurrent()).catch(() => undefined);
    const scope = opts.scope ?? GENERAL_SCOPE;
    const query = String(message ?? "").trim();
    const convId = opts.conversationId ? String(opts.conversationId) : "";
    const convNodeId = convId ? nodeIdFor("chat", convId, scope) : "";

    const seen = new Set<string>();
    const relevant: string[] = [];

    const relevantWork = async (): Promise<string[]> => {
      const out: string[] = [];
      if (query.length <= 3) return out;
      // From this Brain's own KB namespace, so another Brain's hits can never crowd the budget:
      // hybrid with a key, keywords alone without one. The KB url is brain://<nodeId>.
      const hits = await searchKnowledgeBase(brainKbNamespace(scope), query, { k: 8, floor: 0.3 }).catch(() => []);
      const hitIds = hits.map((h) => h.url.replace(/^brain:\/\//, ""));
      if (hitIds.length) {
        const { rows } = await db.query<{ id: string; label: string; kind: string; last_seen_at: unknown }>(
          "SELECT id, label, kind, last_seen_at FROM brain_nodes WHERE id = ANY($1::text[]) AND scope = $2",
          [hitIds, scope],
        );
        for (const h of hits) {
          const nodeId = h.url.replace(/^brain:\/\//, "");
          const node = rows.find((r) => r.id === nodeId);
          // A chunk whose node was forgotten is stale.
          if (!node || nodeId === convNodeId || seen.has(nodeId)) continue;
          seen.add(nodeId);
          const what = LABEL[node.kind as BrainNodeKind] ?? node.kind;
          out.push(`- ${what} (${ago(node.last_seen_at)}): ${oneLine(h.content, 340)}`);
          if (out.length >= RELEVANT) break;
        }
      }
      // Lexical, any-word, over this Brain's runs — works with or without a key.
      if (out.length < RELEVANT) {
        const nodes = await searchBrain(query, 10, { mode: "any", lexicalOnly: true, runsOnly: true, scope }).catch(
          () => [],
        );
        for (const hit of nodes) {
          const n = hit.node;
          if (n.id === convNodeId || seen.has(n.id)) continue;
          seen.add(n.id);
          const what = LABEL[n.kind] ?? n.kind;
          const detail = oneLine(hit.snippet || n.summary || "", 260);
          out.push(`- ${what}: ${oneLine(n.label, 100)} (${ago(n.lastSeenAt)})${detail ? ` — ${detail}` : ""}`);
          if (out.length >= RELEVANT) break;
        }
      }
      return out;
    };
    relevant.push(...(await withTimeout(relevantWork(), TIMEOUT_MS, [] as string[])));

    const recent: string[] = [];
    const { rows } = await db
      .query<{ id: string; kind: string; label: string; last_seen_at: unknown }>(
        `SELECT id, kind, label, last_seen_at FROM brain_nodes
          WHERE scope = $1
            AND kind = ANY($2::text[])
            AND id <> $3
            AND NOT (kind = 'tool' AND COALESCE(meta->>'conversationId', '') = $4 AND $4 <> '')
          ORDER BY last_seen_at DESC
          LIMIT $5`,
        [scope, [...BRAIN_RUN_KINDS], convNodeId, convId, RECENT + RELEVANT],
      )
      .catch(() => ({ rows: [] as { id: string; kind: string; label: string; last_seen_at: unknown }[] }));
    for (const r of rows) {
      if (seen.has(r.id) || recent.length >= RECENT) continue;
      const what = LABEL[r.kind as BrainNodeKind] ?? r.kind;
      recent.push(`- ${ago(r.last_seen_at)} · ${what}: ${oneLine(r.label, 110)}`);
    }

    if (!relevant.length && !recent.length) return "";
    const parts: string[] = [];
    if (relevant.length) parts.push(`Related to this message:\n${relevant.join("\n")}`);
    if (recent.length) parts.push(`Most recent activity:\n${recent.join("\n")}`);
    const out = parts.join("\n\n");
    return out.length > LIMIT ? `${out.slice(0, LIMIT - 1)}…` : out;
  } catch {
    return "";
  }
}
