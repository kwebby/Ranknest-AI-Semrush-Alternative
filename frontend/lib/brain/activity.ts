/**
 * The user's activity outside history and X Master, recorded in the Brain it belongs to.
 *
 * History already feeds the Brain for the research tools (see ./ingest ingestHistoryRow). What
 * never reached history is everything that has its own table or never persists at all:
 * carousels, thumbnails, AI Flow documents, internal-link maps, knowledge-base syncs, Brand
 * Voice builds, the Search Console / Analytics reports the user opens, and a few paid
 * comparisons (backlink gap, keyword gap, domain and AI-visibility compares).
 *
 * Every recorder here follows ./ingest's rules and adds three of its own:
 *
 *  - One node per THING, not per row or per save: a carousel is one node however many slides
 *    are re-rolled, a report is one node per property however often it is opened. Repeat
 *    visits count as hits on that node (a new sourceKey), refreshes of the same visit do not.
 *  - Only the user's own words, addresses, counts and our own numbers go into a summary. A
 *    carousel's source digest, a research node's SERP snippets, a crawled page's title, an AI
 *    diagnosis of a page — all written by someone else or grounded in someone else's text —
 *    never do: the Brain is replayed into chat prompts (ingest.ts THIRD_PARTY_TEXT).
 *  - Automatic work is not activity. Nothing here is called from the cron route, the llms.txt
 *    scheduler or a stale-cache rebuild; the recorders sit on the user's own request paths.
 *
 * Saves that fire constantly (the AI Flow canvas autosaves every 2.5 s, the Planner board every
 * 700 ms, the carousel editor on every keystroke) go through a per-thing GATE: a save that
 * changes nothing the Brain keeps is dropped, and changes inside the throttle window collapse
 * into one trailing write.
 *
 * The *Event builders are pure and shared with ./backfill-activity, which folds rows written
 * before these hooks existed into the same nodes. Every live record also writes the thing's
 * backfill key (ledgerKey), so a node the user later forgets is never re-created from its row.
 *
 * Server-only.
 */

import { createHash } from "node:crypto";
import { pg } from "@/lib/db/pg";
import type { CarouselSource } from "@/lib/carousels/types";
import type { KbSyncResult } from "@/lib/kb/types";
import type { BrandVoice } from "@/lib/brand/types";
import type { IndexationPage, IndexationReport, InspectRunResult, ReportType, StoredReport } from "@/lib/gsc/types";
import type { InsightCard, InsightKind } from "@/lib/gsc/insights/types";
import type { GaPageRow, GaReport, GaSourceRow } from "@/lib/ga/report";
import { sourceBrand } from "@/lib/ga/sources";
import { isTime, plannerBrainItems } from "@/lib/planner/store";
import { dayKey, noteTitle, parsePageId, plannerHref, type PlannerPage } from "@/lib/planner/types";
import { recordBrainEvent, whenIngestIdle } from "./ingest";
import { termEntities } from "./extract";
import { forgetNode, forgetNodes, markIngested } from "./store";
import { clip, entityKey, hostOf, nodeIdFor, normProperty, normTerm, normUrl, propertyHost } from "./normalize";
import { brainScopeOf } from "./scope";
import type { BrainEdgeKind, BrainEntityKind, BrainEntityRef, BrainEvent, BrainRunKind } from "./types";

/* ------------------------------------------------------------------ helpers */

type Obj = Record<string, unknown>;

const obj = (value: unknown): Obj | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : null;
const arr = (value: unknown, max = 200): unknown[] => (Array.isArray(value) ? value.slice(0, max) : []);
const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

const sha1 = (text: string): string => createHash("sha1").update(text).digest("hex");

/** Compact numbers the way the report screens show them. */
const fmt = (value: unknown): string => {
  const n = num(value);
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 10_000) return `${Math.round(n / 1000)}k`;
  return Number.isInteger(n) ? n.toLocaleString("en-US") : n.toFixed(1);
};

/** UTC day of a timestamp — repeat visits on one day are one hit, the next day is another. */
const dayOf = (at?: string | null): string => {
  const t = at ? Date.parse(at) : NaN;
  return new Date(Number.isFinite(t) ? t : Date.now()).toISOString().slice(0, 10);
};

/** The site a property is about, for labels: "sc-domain:kelmio.example" → "kelmio.example". */
const siteOf = (property: string | null | undefined): string => {
  const raw = str(property);
  return (raw && (propertyHost(raw) ?? raw.replace(/^sc-domain:/i, ""))) || "";
};

const DOMAIN_RE = /^(?:[a-z0-9-]+\.)+[a-z]{2,24}$/i;

/**
 * Entity refs de-duplicated on the canonical key (the same rule ingest applies), with a cap
 * per kind so no single run fans out into dozens of edges. "about" refs are never capped.
 */
class Refs {
  private readonly list: BrainEntityRef[] = [];
  private readonly seen = new Map<string, BrainEntityRef>();
  private readonly counts = new Map<BrainEntityKind, number>();
  constructor(private readonly caps: Partial<Record<BrainEntityKind, number>> = {}) {}

  add(kind: BrainEntityKind, label: unknown, edge: BrainEdgeKind = "mentions"): this {
    const key = entityKey(kind, label);
    if (!key) return this;
    const id = `${kind}:${key}`;
    const existing = this.seen.get(id);
    if (existing) {
      if (edge === "about") existing.edge = "about";
      return this;
    }
    const used = this.counts.get(kind) ?? 0;
    if (edge !== "about" && used >= (this.caps[kind] ?? 10)) return this;
    this.counts.set(kind, used + 1);
    const ref: BrainEntityRef = {
      kind,
      label: kind === "brand" || kind === "property" ? clip(String(label), 80) : key,
      edge,
      href: kind === "site" ? `https://${key}` : kind === "page" ? key : null,
    };
    this.seen.set(id, ref);
    this.list.push(ref);
    return this;
  }

  /** Keyphrases of the user's own text as topic hubs. */
  terms(text: string, limit: number): this {
    for (const ref of termEntities(text, limit)) this.add("term", ref.label, "mentions");
    return this;
  }

  /** A property and the site it is: the Brain's own hub pair. */
  property(property: string | null | undefined): this {
    const raw = str(property);
    if (!raw || raw.startsWith("x:@")) return this;
    this.add("property", raw, "about");
    const site = propertyHost(raw);
    if (site) this.add("site", site, "about");
    return this;
  }

  all(): BrainEntityRef[] {
    return this.list;
  }
}

/**
 * The brain_ingested key that says "this thing is in the Brain" — written by the backfill when
 * it folds a row, and by the live hooks when they record one. One format, used by both.
 */
export const ledgerKey = (
  kind: Extract<BrainRunKind, "carousel" | "thumb" | "flow" | "planner" | "ilinks" | "brandvoice" | "kbsync">,
  id: string,
): string => `backfill:${kind}:${id}`;

/** Send an event; once it has been handled, mark the thing as in the Brain for the backfill. */
const send = (ev: BrainEvent, ledger?: string): Promise<unknown> => {
  const written = recordBrainEvent(ev);
  if (ledger) void written.finally(() => markIngested([ledger]).catch(() => undefined));
  return written;
};

/* ------------------------------------------------------------------ gates */

interface Gate {
  sig: string;
  at: number;
  timer: ReturnType<typeof setTimeout> | null;
  pending: BrainEvent | null;
  ledger?: string;
  /**
   * For things that can change property (an AI Flow moves when the user picks another property
   * in its canvas's menu): the Brain it was last written to, so a move forgets the copy left in
   * the old Brain. Undefined until the first write — which checks once per process.
   */
  movable?: boolean;
  scope?: string;
  /** The last write, so a delete can wait for it instead of racing it. */
  inflight: Promise<unknown> | null;
}

type ActivityGlobal = typeof globalThis & { __brainActivityGates?: Map<string, Gate> };
const g = globalThis as ActivityGlobal;
/** Gates are tiny; the cap only stops a very long session from growing the map forever. */
const MAX_GATES = 500;

const gates = (): Map<string, Gate> => (g.__brainActivityGates ??= new Map());

/** What the Brain would keep of an event — a save that does not change it is not recorded. */
const signature = (ev: BrainEvent): string =>
  sha1(
    JSON.stringify([
      ev.scope ?? "",
      ev.label,
      ev.summary ?? "",
      ev.href ?? "",
      (ev.entities ?? []).map((e) => `${e.kind}:${e.label}:${e.edge ?? ""}`),
    ]),
  );

const emit = (gate: Gate, ev: BrainEvent, sig: string): void => {
  gate.sig = sig;
  gate.at = Date.now();
  const scope = ev.scope ?? "";
  const moved = gate.movable && gate.scope !== scope;
  gate.scope = scope;
  gate.inflight = (moved ? forgetInOtherBrains(ev) : Promise.resolve()).then(() => send(ev, gate.ledger));
};

/** The same thing's node in any Brain other than the event's own — what a move leaves behind. */
async function forgetInOtherBrains(ev: BrainEvent): Promise<void> {
  try {
    const db = await pg();
    const runKey = ev.runKey || ev.sourceKey;
    if (!db) return;
    const suffix = `::${ev.kind}:${runKey}`;
    const { rows } = await db.query<{ id: string }>(
      "SELECT id FROM brain_nodes WHERE kind = $1 AND (id = $2 OR right(id, $3) = $4) AND id <> $5",
      [ev.kind, `${ev.kind}:${runKey}`, suffix.length, suffix, nodeIdFor(ev.kind, runKey, ev.scope ?? "")],
    );
    if (rows.length) await forgetNodes(rows.map((r) => r.id));
  } catch {
    // A stale copy in the old Brain is untidy, not harmful; the new node is written regardless.
  }
}

/**
 * Record through a gate: identical content is dropped, and within `minGapMs` of the last write
 * only the latest state is kept and written once the window closes. `minGapMs` 0 writes now
 * (still tracked, so a delete right after a create waits for it).
 */
function gated(key: string, ev: BrainEvent, minGapMs: number, ledger: string, movable = false): void {
  const map = gates();
  let gate = map.get(key);
  const sig = signature(ev);
  if (gate && gate.sig === sig && !gate.pending) return;
  if (!gate) gate = { sig: "", at: 0, timer: null, pending: null, inflight: null, ledger, movable };
  // Re-insert so the map iterates least-recently-used first.
  map.delete(key);
  map.set(key, gate);

  const now = Date.now();
  if (!gate.timer && now - gate.at >= minGapMs) {
    emit(gate, ev, sig);
  } else {
    gate.pending = ev;
    if (!gate.timer) {
      const current = gate;
      current.timer = setTimeout(
        () => {
          current.timer = null;
          const next = current.pending;
          current.pending = null;
          if (!next) return;
          const nextSig = signature(next);
          if (nextSig !== current.sig) emit(current, next, nextSig);
        },
        Math.max(0, gate.at + minGapMs - now),
      );
      // A pending Brain write must never keep the process alive.
      (current.timer as { unref?: () => void }).unref?.();
    }
  }

  if (map.size > MAX_GATES) {
    for (const [k, v] of map) {
      if (map.size <= MAX_GATES) break;
      if (!v.timer) map.delete(k);
    }
  }
}

/**
 * Before the Brain page forgets one node or a whole Brain (every Brain with no target): drop
 * the held writes that would re-create it — a carousel edit waits out its window and would land
 * after the delete — wait for writes already sent, then for everything queued before this call.
 * Never throws.
 */
export async function settleBeforeForget(target: { scope?: string; nodeId?: string } = {}): Promise<void> {
  try {
    const hits = (ev: BrainEvent): boolean =>
      target.nodeId !== undefined
        ? nodeIdFor(ev.kind, ev.runKey || ev.sourceKey, ev.scope ?? "") === target.nodeId
        : target.scope === undefined || (ev.scope ?? "") === target.scope;
    const waits: Promise<unknown>[] = [];
    for (const gate of gates().values()) {
      if (gate.inflight) waits.push(gate.inflight.catch(() => null));
      // Drop only the held write. The gate stays, so saving the same content again afterwards
      // is still recognised as no change rather than recorded as new activity.
      if (gate.pending && hits(gate.pending)) {
        if (gate.timer) clearTimeout(gate.timer);
        gate.timer = null;
        gate.pending = null;
      }
    }
    await Promise.all(waits);
    await whenIngestIdle();
  } catch {
    // Forgetting goes ahead regardless.
  }
}

/** Drop a thing's gate (its pending write included) and wait for the write already sent. */
async function settleGate(key: string): Promise<void> {
  const gate = gates().get(key);
  if (!gate) return;
  if (gate.timer) clearTimeout(gate.timer);
  gates().delete(key);
  await gate.inflight?.catch(() => null);
}

/**
 * Forget a thing whose run key is globally unique (a carousel, a thumbnail, a flow) in
 * whichever Brain holds it — its property may have changed since it was recorded.
 */
async function forgetRunEverywhere(kind: BrainRunKind, runKey: string): Promise<void> {
  try {
    await settleGate(`${kind}:${runKey}`);
    const db = await pg();
    if (!db) return;
    const suffix = `::${kind}:${runKey}`;
    const { rows } = await db.query<{ id: string }>(
      "SELECT id FROM brain_nodes WHERE kind = $1 AND (id = $2 OR right(id, $3) = $4)",
      [kind, `${kind}:${runKey}`, suffix.length, suffix],
    );
    if (rows.length) await forgetNodes(rows.map((r) => r.id));
  } catch {
    // The delete the user asked for already happened; the Brain catches up on its own terms.
  }
}

/** Forget a per-Brain node (a KB sync, a Brand Voice, a link map). */
async function forgetScoped(kind: BrainRunKind, runKey: string, scope: string): Promise<void> {
  try {
    await forgetNode(nodeIdFor(kind, runKey, scope));
  } catch {
    // best-effort
  }
}

/** Fire-and-forget without a gate. */
const record = (ev: BrainEvent | null, ledger?: string): void => {
  try {
    if (ev) void send(ev, ledger);
  } catch {
    // Recording is best-effort; the user's action already happened.
  }
};

/* ------------------------------------------------------------------ carousels */

export interface CarouselActivity {
  id: string;
  seq: number;
  property: string | null;
  title: string;
  ratio?: string | null;
  source: Partial<CarouselSource> | null;
  brand?: { brandName?: string | null } | null;
  slides: { headline?: string | null; role?: string | null; rendered?: boolean; imageUrl?: string | null }[];
}

/**
 * A carousel is one node for its whole life. Its text is only kept when it is the user's:
 * a typed topic or title. When the carousel was made from a URL or video and the user typed
 * nothing, its topic and default title ARE that page's title — somebody else's words — so the
 * node is named after the address instead.
 */
export function carouselEvent(
  doc: CarouselActivity,
  opts: { at?: string; sourceKey?: string } = {},
): BrainEvent | null {
  if (!doc?.id) return null;
  const scope = brainScopeOf(doc.property);
  const src = doc.source ?? {};
  const kind = str(src.kind) || "topic";
  const typedTopic = kind === "topic" || kind === "research" || kind === "pdf" || src.topicFromSource === false;
  const topic = typedTopic ? str(src.topic) : "";
  const title = str(doc.title);
  // Without a typed topic, a title equal to the source's topic was derived from the page.
  const ownTitle = title && !(!typedTopic && title === str(src.topic)) && !/^untitled/i.test(title) ? title : "";
  const sourceUrl = normUrl(src.url ?? "");
  const host = sourceUrl ? hostOf(sourceUrl) : null;
  const label =
    ownTitle || topic || (host ? `Carousel from ${host}` : kind === "pdf" ? "Carousel from a PDF" : "Carousel");

  const slides = arr(doc.slides, 40).map(obj).filter((s): s is Obj => !!s);
  const rendered = slides.filter((s) => s.rendered === true || !!str(s.imageUrl)).length;
  const research = src.research === true || kind === "research";
  const sources = arr(src.sources, 12)
    .map((s) => normUrl(obj(s)?.url ?? ""))
    .filter((u): u is string => !!u);
  const brandName = str(doc.brand?.brandName);

  const refs = new Refs({ term: 8, page: 7, site: 4 });
  if (topic) refs.add("term", topic, "about").terms(topic, 4);
  if (ownTitle) refs.terms(ownTitle, 4);
  if (sourceUrl) refs.add("page", sourceUrl, "about");
  for (const url of sources) refs.add("page", url, "mentions");
  if (brandName) refs.add("brand", brandName, "mentions");

  // Slide copy is the model's writing from the user's topic — kept only when nothing
  // third-party (a page, a transcript, web research) went into it.
  const headlines =
    kind === "topic" && !research
      ? slides.map((s) => clip(str(s.headline), 90)).filter(Boolean).slice(0, 8)
      : [];
  const lines = [
    `Carousel "${clip(label, 120)}": ${slides.length} ${slides.length === 1 ? "slide" : "slides"} (${rendered} rendered)` +
      `${doc.ratio ? `, ${doc.ratio}` : ""}${brandName ? `, in the ${brandName} brand` : ""}.`,
    topic ? `Topic: ${clip(topic, 200)}${research ? " (with web research)" : ""}.` : "",
    sourceUrl ? `Made from ${kind === "youtube" ? "the video" : "the page"} ${sourceUrl}.` : "",
    kind === "pdf" && src.fileName ? `Made from the PDF ${clip(str(src.fileName), 80)}.` : "",
    sources.length ? `${sources.length} source(s) cited.` : "",
    headlines.length ? `Slides: ${headlines.join(" / ")}.` : "",
  ];

  const runKey = `carousel:${doc.id}`;
  return {
    sourceKey: opts.sourceKey ?? `${runKey}:${dayOf(opts.at)}`,
    kind: "carousel",
    scope,
    runKey,
    label: clip(label, 140),
    summary: lines.filter(Boolean).join(" "),
    href: `/ai/carousels/${doc.seq}`,
    property: doc.property ?? null,
    meta: { carouselId: doc.id, seq: doc.seq, slides: slides.length, rendered, source: kind },
    entities: refs.all(),
    at: opts.at,
    replace: true,
  };
}

/** Created, edited or a slide rendered — the carousel's one node, refreshed at most every 30 s. */
export function recordCarousel(doc: CarouselActivity | null | undefined): void {
  try {
    const ev = doc ? carouselEvent(doc) : null;
    if (ev && doc) gated(`carousel:${ev.runKey}`, ev, 30_000, ledgerKey("carousel", doc.id));
  } catch {
    // best-effort
  }
}

export const forgetCarousel = (id: string): Promise<void> => forgetRunEverywhere("carousel", `carousel:${id}`);

/* ------------------------------------------------------------------ thumbnails */

export interface ThumbActivity {
  id: string;
  title: string;
  /** The wizard spec (lib/thumbs ThumbSpec) — only the user-typed fields are read. */
  spec: {
    title?: string;
    templateId?: string | null;
    persons?: unknown[];
    background?: { prompt?: string } | null;
    textStyle?: { subtitle?: string } | null;
    aspectRatio?: string;
    modelId?: string;
  } | null;
  variants: number;
}

/** A generated thumbnail project. Everything kept is typed by the user in the wizard. */
export function thumbEvent(
  project: ThumbActivity,
  scope: string,
  opts: { at?: string; sourceKey?: string; property?: string | null } = {},
): BrainEvent | null {
  if (!project?.id) return null;
  const spec = project.spec ?? {};
  const title = str(project.title) || str(spec.title);
  const subtitle = str(spec.textStyle?.subtitle);
  const background = str(spec.background?.prompt);
  const persons = arr(spec.persons, 10).length;

  const refs = new Refs({ term: 8 });
  if (title && title.length <= 60) refs.add("term", title, "about");
  refs.terms([title, subtitle, background].filter(Boolean).join(". "), 6);

  const runKey = `thumb:${project.id}`;
  const lines = [
    `Thumbnail "${clip(title || "Untitled", 120)}"${subtitle ? ` — "${clip(subtitle, 100)}"` : ""}: ` +
      `${project.variants} variant(s)${spec.aspectRatio ? `, ${spec.aspectRatio}` : ""}` +
      `${spec.modelId ? `, ${spec.modelId}` : ""}.`,
    background ? `Background: ${clip(background, 240)}.` : "",
    persons ? `${persons} ${persons === 1 ? "person" : "people"} in shot.` : "",
    spec.templateId ? "Styled on a saved template." : "",
  ];
  return {
    // Every generate is a visit; re-recording the same batch is not.
    sourceKey: opts.sourceKey ?? `${runKey}:${project.variants}`,
    kind: "thumb",
    scope,
    runKey,
    label: clip(title || "Thumbnail", 140),
    summary: lines.filter(Boolean).join(" "),
    href: `/ai/thumbnails/${project.id}`,
    property: opts.property ?? null,
    meta: { projectId: project.id, variants: project.variants },
    entities: refs.all(),
    at: opts.at,
    replace: true,
  };
}

export function recordThumb(
  project: ThumbActivity | null | undefined,
  scope: string,
  property?: string | null,
): void {
  try {
    const ev = project ? thumbEvent(project, scope, { property }) : null;
    if (ev && project) gated(`thumb:${ev.runKey}`, ev, 0, ledgerKey("thumb", project.id));
  } catch {
    // best-effort
  }
}

export const forgetThumb = (id: string): Promise<void> => forgetRunEverywhere("thumb", `thumb:${id}`);

/* ------------------------------------------------------------------ AI Flow */

export interface FlowActivity {
  id: string;
  seq: number;
  name: string;
  property: string | null;
  /** Canvas node records ({ type, data }) — only data.kind/title/topic/links/format are read. */
  nodes: unknown[];
}

const FLOW_CONTENT = new Set(["content", "social", "research", "outline", "note"]);

/**
 * An AI Flow document: its name, the topics the user asked for, how many pieces of which
 * format it produced and the internal links they use. Research digests (SERP snippets, AI takes)
 * and the pieces' titles and bodies never go in — they are grounded in pages somebody else wrote.
 */
export function flowEvent(flow: FlowActivity, opts: { at?: string; sourceKey?: string } = {}): BrainEvent | null {
  if (!flow?.id) return null;
  const data = arr(flow.nodes, 400)
    .map((n) => obj(obj(n)?.data))
    .filter((d): d is Obj => !!d && FLOW_CONTENT.has(str(d.kind)));
  const count = (kind: string) => data.filter((d) => d.kind === kind).length;
  const topics = [...new Set(data.map((d) => str(d.topic)).filter(Boolean))].slice(0, 6);
  const pieces = data
    .filter((d) => d.kind === "content" || d.kind === "social" || d.kind === "outline")
    .map((d) => ({ title: str(d.title), format: str(d.formatName) || str(d.platform) }))
    .filter((p) => p.title);
  const links = [
    ...new Set(
      data.flatMap((d) =>
        arr(d.links, 40)
          .map((l) => normUrl(typeof l === "string" ? l : (obj(l)?.url ?? "")))
          .filter((u): u is string => !!u),
      ),
    ),
  ];

  const refs = new Refs({ term: 12, page: 8, site: 3 });
  for (const t of topics.slice(0, 4)) refs.add("term", t, "about");
  for (const url of links) refs.add("page", url, "mentions");
  // A piece's title is the model's headline, written after web research or from a pasted page
  // by default — so, as with carousels, only how many pieces of which format are recorded.
  const formats = new Map<string, number>();
  for (const p of pieces) formats.set(p.format || "piece", (formats.get(p.format || "piece") ?? 0) + 1);

  const name = str(flow.name) || "Untitled flow";
  const parts = [
    count("content") && `${count("content")} content piece(s)`,
    count("social") && `${count("social")} social post(s)`,
    count("outline") && `${count("outline")} outline(s)`,
    count("research") && `${count("research")} research node(s)`,
    count("note") && `${count("note")} note(s)`,
  ].filter(Boolean);
  const lines = [
    `AI Flow document "${clip(name, 120)}": ${arr(flow.nodes, 10_000).length} nodes` +
      `${parts.length ? ` — ${parts.join(", ")}` : ""}.`,
    topics.length ? `Topics: ${topics.map((t) => clip(t, 100)).join("; ")}.` : "",
    formats.size
      ? `Formats: ${[...formats]
          .slice(0, 8)
          .map(([format, n]) => `${clip(format, 30)}${n > 1 ? ` ×${n}` : ""}`)
          .join(", ")}.`
      : "",
    links.length ? `Uses ${links.length} internal link(s).` : "",
  ];

  const runKey = `flow:${flow.id}`;
  return {
    sourceKey: opts.sourceKey ?? `${runKey}:${dayOf(opts.at)}`,
    kind: "flow",
    scope: brainScopeOf(flow.property),
    runKey,
    label: clip(name, 140),
    summary: lines.filter(Boolean).join(" "),
    href: `/flow/${flow.seq}`,
    property: flow.property ?? null,
    meta: { flowId: flow.id, seq: flow.seq, nodes: arr(flow.nodes, 10_000).length, pieces: pieces.length },
    entities: refs.all(),
    at: opts.at,
    replace: true,
  };
}

/**
 * Created or autosaved. The canvas saves every 2.5 s while anything moves, so this is gated:
 * a save that only moved nodes around changes nothing here and is dropped, and real edits
 * land at most once a minute. The flow is recorded under its own property, never the one
 * selected in the app; when the user moves it (the canvas's property menu), or its first edit
 * files one that had none, the node moves with it instead of leaving a copy in the old Brain.
 */
export function recordFlow(flow: FlowActivity | null | undefined): void {
  try {
    const ev = flow ? flowEvent(flow) : null;
    if (ev && flow) gated(`flow:${ev.runKey}`, ev, 60_000, ledgerKey("flow", flow.id), true);
  } catch {
    // best-effort
  }
}

export const forgetFlow = (id: string): Promise<void> => forgetRunEverywhere("flow", `flow:${id}`);

/* ------------------------------------------------------------------ Planner */

/**
 * One stored planner item as the event reads it: a PlannerItemRecord, or the trimmed copy
 * lib/planner/store plannerBrainItems returns. `data` is the serialised node; only its own
 * `data` bag's user-written fields are read.
 */
export interface PlannerActivityItem {
  kind: string;
  day: string | null;
  data: Record<string, unknown>;
}

/** How a page's contents are counted, in the order the summary lists them. */
const PLANNER_NOUNS: [string, string, string][] = [
  ["note", "note", "notes"],
  ["doc", "document", "documents"],
  ["sticker", "sticker", "stickers"],
  ["logo", "logo", "logos"],
  ["sticky", "sticky note", "sticky notes"],
  ["text", "text box", "text boxes"],
  ["shape", "shape", "shapes"],
  ["icon", "icon", "icons"],
  ["image", "picture", "pictures"],
  ["draw", "drawing", "drawings"],
  ["highlight", "highlight", "highlights"],
  ["edge", "connector", "connectors"],
];

/** A note's markdown as plain sentences, for topic extraction only. */
const plainNote = (markdown: string): string =>
  markdown
    .split("\n")
    .map((line) => noteTitle(line, 400))
    .filter(Boolean)
    .join(". ");

/**
 * One Planner page — a month, a week or a day — as one node in one Brain. `items` are the ones
 * made while `property` was selected (refreshPlanner groups them): the planner is one board for
 * every property, so each Brain gets only what was written in it.
 *
 * What it keeps is the user's own: the first line of each note (with its time, its day on a
 * month or week page, and whether it is done), the text typed on sticky notes and text boxes,
 * the stamps used, and how many of each kind of thing the page holds. A document card is only counted — the document is an AI Flow
 * flow, and recordFlow already remembers it (with its own third-party-text rules) — and a
 * picture is only counted, never described.
 */
export function plannerEvent(
  page: PlannerPage,
  items: PlannerActivityItem[],
  property: string | null,
  opts: { at?: string; sourceKey?: string } = {},
): BrainEvent | null {
  if (!page?.id) return null;
  const rows = arr(items, 5000)
    .map((item) => {
      const it = obj(item);
      if (!it) return null;
      const node = obj(it.data);
      return { kind: str(it.kind), day: str(it.day) || null, data: obj(node?.data) ?? {} };
    })
    .filter((it): it is { kind: string; day: string | null; data: Obj } => !!it && !!it.kind);
  const things = rows.filter((it) => it.kind !== "edge");
  if (!things.length) return null;

  const counts = new Map<string, number>();
  for (const it of rows) {
    const key = it.kind === "draw" && it.data.fill === "marker" ? "highlight" : it.kind;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const known = new Set(PLANNER_NOUNS.map(([k]) => k));
  const other = [...counts].filter(([k]) => !known.has(k)).reduce((n, [, c]) => n + c, 0);
  const parts = [
    ...PLANNER_NOUNS.filter(([k]) => counts.get(k)).map(([k, one, many]) => {
      const n = counts.get(k) ?? 0;
      return `${n} ${n === 1 ? one : many}`;
    }),
    other ? `${other} other item${other === 1 ? "" : "s"}` : "",
  ].filter(Boolean);

  const notes = things
    .filter((it) => it.kind === "note")
    .map((it, i) => ({
      i,
      day: it.day,
      time: isTime(it.data.time) ? str(it.data.time) : "",
      done: it.data.done === true,
      title: noteTitle(str(it.data.markdown), 80),
      text: plainNote(str(it.data.markdown)),
    }));
  const listed = notes
    .filter((n) => n.title)
    .sort(
      (a, b) =>
        (a.day ?? "").localeCompare(b.day ?? "") ||
        (a.time && b.time ? a.time.localeCompare(b.time) : a.time ? -1 : b.time ? 1 : 0) ||
        a.i - b.i,
    );
  const noteLine = listed
    .slice(0, 8)
    .map((n) =>
      [page.view !== "day" && n.day ? n.day : "", n.time, n.title, n.done ? "(done)" : ""].filter(Boolean).join(" "),
    );
  const done = notes.filter((n) => n.done).length;

  const written = things
    .filter((it) => it.kind === "sticky" || it.kind === "text")
    .map((it) => clip(str(it.data.text), 80))
    .filter(Boolean);
  const stamps = new Map<string, number>();
  for (const it of things) {
    const label = it.kind === "sticker" ? clip(str(obj(it.data.stamp)?.label), 30).toUpperCase() : "";
    if (label) stamps.set(label, (stamps.get(label) ?? 0) + 1);
  }

  const start = dayKey(page.start);
  const span = page.view === "day" ? start : page.view === "week" ? `${start} to ${dayKey(page.end)}` : page.key;
  const more = listed.length - noteLine.length;
  const lines = [
    `Planner ${page.view} page "${clip(page.label, 60)}" (${span}): ${parts.join(", ")}.`,
    noteLine.length
      ? `Notes: ${noteLine.join("; ")}${more > 0 ? `; and ${more} more` : ""}.`
      : "",
    done ? `${done} of ${notes.length} ${notes.length === 1 ? "note" : "notes"} done.` : "",
    written.length ? `Also written on the page: ${written.slice(0, 4).map((t) => `"${t}"`).join("; ")}.` : "",
    stamps.size
      ? `Stamps: ${[...stamps]
          .slice(0, 8)
          .map(([label, n]) => `${label}${n > 1 ? ` ×${n}` : ""}`)
          .join(", ")}.`
      : "",
  ];

  const refs = new Refs({ term: 10 });
  refs.terms([...notes.map((n) => n.text), ...written].join(". ").slice(0, 6000), 8);

  const runKey = `planner:${page.id}`;
  return {
    sourceKey: opts.sourceKey ?? `${runKey}:${dayOf(opts.at)}`,
    kind: "planner",
    scope: brainScopeOf(property),
    runKey,
    label: clip(`Planner · ${page.label}`, 140),
    summary: lines.filter(Boolean).join(" "),
    href: plannerHref(page.view, start),
    property: property ?? null,
    meta: { page: page.id, view: page.view, day: start, items: things.length, notes: notes.length, done },
    entities: refs.all(),
    at: opts.at,
    replace: true,
  };
}

type PlannerGlobal = typeof globalThis & {
  __brainPlannerTimers?: Map<string, ReturnType<typeof setTimeout>>;
  __brainPlannerRuns?: Map<string, Promise<void>>;
};

/**
 * The board saves every 700 ms while the user draws or types; re-reading the page for each of
 * those saves would be wasted work the gate then throws away. A page is re-read once its saves
 * have paused this long.
 */
const PLANNER_SETTLE_MS = 1500;

const plannerTimers = (): Map<string, ReturnType<typeof setTimeout>> =>
  ((globalThis as PlannerGlobal).__brainPlannerTimers ??= new Map());

/**
 * The refresh running for each page. A second one waits for it: two refreshes interleaving
 * could read the page in one order and write or forget its nodes in the other, leaving a Brain
 * with items deleted in between.
 */
const plannerRuns = (): Map<string, Promise<void>> => ((globalThis as PlannerGlobal).__brainPlannerRuns ??= new Map());

/** The gate for one page's node in one Brain. Page ids never contain "@"; a scope may. */
const plannerGatePrefix = (pageId: string): string => `planner:planner:${pageId}@`;

/**
 * Forget the page's node in every Brain not in `keep`: first the writes still held or in flight
 * for those Brains (so none lands after the forget), then the nodes already stored.
 */
async function forgetPlannerScopes(pageId: string, keep: ReadonlySet<string>): Promise<void> {
  const prefix = plannerGatePrefix(pageId);
  for (const key of [...gates().keys()]) {
    if (key.startsWith(prefix) && !keep.has(key.slice(prefix.length))) await settleGate(key);
  }
  const db = await pg();
  if (!db) return;
  const runKey = `planner:${pageId}`;
  const suffix = `::planner:${runKey}`;
  const { rows } = await db.query<{ id: string }>(
    "SELECT id FROM brain_nodes WHERE kind = 'planner' AND (id = $1 OR right(id, $2) = $3)",
    [`planner:${runKey}`, suffix.length, suffix],
  );
  const kept = new Set([...keep].map((scope) => nodeIdFor("planner", runKey, scope)));
  const stale = rows.map((r) => r.id).filter((id) => !kept.has(id));
  if (stale.length) await forgetNodes(stale);
}

/**
 * Re-read a page and file it as one node per Brain: every item belongs to the property selected
 * when it was made (planner_items.property, never changed afterwards), items made with none
 * belong to General. A Brain whose items are all gone from the page loses its node. The run key
 * is `planner:<pageId>` in every Brain — node ids carry the scope — so each node keeps its id
 * and history however the rest of the page changes.
 */
async function refreshPlanner(page: PlannerPage): Promise<void> {
  try {
    const items = await plannerBrainItems(page.id);
    if (!items) return;
    const groups = new Map<string, { property: string | null; items: PlannerActivityItem[] }>();
    for (const item of items) {
      const scope = brainScopeOf(item.property);
      const group = groups.get(scope);
      if (group) group.items.push(item);
      else groups.set(scope, { property: item.property, items: [item] });
    }
    const live = new Set<string>();
    for (const [scope, group] of groups) {
      const ev = plannerEvent(page, group.items, group.property);
      // Only connectors left in this Brain: not activity, so it is forgotten below.
      if (!ev) continue;
      live.add(scope);
      gated(`${plannerGatePrefix(page.id)}${scope}`, ev, 60_000, ledgerKey("planner", page.id));
    }
    await forgetPlannerScopes(page.id, live);
  } catch {
    // best-effort
  }
}

/** Run a page's refresh after any refresh of it still running. */
function queuePlannerRefresh(page: PlannerPage): void {
  const runs = plannerRuns();
  const run = (runs.get(page.id) ?? Promise.resolve()).then(() => refreshPlanner(page));
  runs.set(page.id, run);
  void run.finally(() => {
    if (runs.get(page.id) === run) runs.delete(page.id);
  });
}

/**
 * A planner page was saved, given a quick note, or had an item moved away. Each Brain that has
 * items on the page gets that page's node with only its own items, and real edits reach it at
 * most once a minute. Which Brain an item belongs to was decided when it was made, so the
 * property selected now does not matter here.
 */
export function recordPlanner(pageId: string): void {
  try {
    const page = parsePageId(pageId);
    if (!page) return;
    const timers = plannerTimers();
    const pending = timers.get(page.id);
    if (pending) clearTimeout(pending);
    const timer = setTimeout(() => {
      timers.delete(page.id);
      queuePlannerRefresh(page);
    }, PLANNER_SETTLE_MS);
    // A pending Brain write must never keep the process alive.
    (timer as { unref?: () => void }).unref?.();
    timers.set(page.id, timer);
  } catch {
    // best-effort
  }
}

/** Forget a planner page in every Brain. */
export async function forgetPlanner(pageId: string): Promise<void> {
  try {
    await forgetPlannerScopes(pageId, new Set());
  } catch {
    // The Brain catches up on the page's next save.
  }
}

/* ------------------------------------------------------------------ internal links */

export interface IlinksActivity {
  property: string;
  source: string;
  runId?: string | null;
  generatedAt?: string | null;
  demo?: boolean;
  stats: {
    pages?: number;
    indexedPages?: number;
    contextualLinks?: number;
    orphans?: number;
    weakPages?: number;
    opportunities?: number;
  };
  /** Orphan page URLs, strongest first. */
  orphans: string[];
  /** Pages the suggestions most want linked to, best first. */
  targets: string[];
}

/** The pieces of a built map the Brain keeps: counts and page addresses — never titles or anchors. */
export function ilinksFromMap(map: {
  demo?: boolean;
  generatedAt?: string;
  stats?: IlinksActivity["stats"];
  pages?: { url?: string; isOrphan?: boolean; authority?: number }[];
  suggestions?: { targetUrl?: string; score?: number }[];
}): Pick<IlinksActivity, "demo" | "generatedAt" | "stats" | "orphans" | "targets"> {
  const orphans = arr(map.pages, 20_000)
    .map(obj)
    .filter((p): p is Obj => !!p && p.isOrphan === true && !!str(p.url))
    .sort((a, b) => num(b.authority) - num(a.authority))
    .slice(0, 8)
    .map((p) => str(p.url));
  const targets: string[] = [];
  for (const s of arr(map.suggestions, 5000)
    .map(obj)
    .filter((s): s is Obj => !!s && !!str(s.targetUrl))
    .sort((a, b) => num(b.score) - num(a.score))) {
    if (!targets.includes(str(s.targetUrl))) targets.push(str(s.targetUrl));
    if (targets.length >= 6) break;
  }
  return { demo: map.demo === true, generatedAt: map.generatedAt ?? null, stats: map.stats ?? {}, orphans, targets };
}

export function ilinksEvent(
  input: IlinksActivity,
  opts: { at?: string; sourceKey?: string } = {},
): BrainEvent | null {
  if (!input?.property || input.demo) return null;
  const scope = brainScopeOf(input.property);
  const key = normProperty(input.property);
  if (!key) return null;
  const site = siteOf(input.property);
  const s = input.stats ?? {};
  const refs = new Refs({ page: 12, site: 2 }).property(input.property);
  for (const url of input.orphans.slice(0, 8)) refs.add("page", url, "mentions");
  for (const url of input.targets.slice(0, 6)) refs.add("page", url, "mentions");
  const lines = [
    `Internal link map of ${site || input.property} (from ${input.source}): ${fmt(s.pages)} pages, ` +
      `${fmt(s.contextualLinks)} in-content links, ${fmt(s.orphans)} orphan pages, ${fmt(s.weakPages)} weakly linked, ` +
      `${fmt(s.opportunities)} link opportunities.`,
    input.orphans.length ? `Orphans include: ${input.orphans.slice(0, 6).join(", ")}.` : "",
    input.targets.length ? `Pages most worth linking to: ${input.targets.slice(0, 6).join(", ")}.` : "",
  ];
  const runKey = `ilinks:${key}`;
  return {
    sourceKey:
      opts.sourceKey ??
      (input.runId ? `ilinks:run:${input.runId}` : `ilinks:${scope}:${key}:${input.generatedAt ?? Date.now()}`),
    kind: "ilinks",
    scope,
    runKey,
    label: `Internal links · ${site || input.property}`,
    summary: lines.filter(Boolean).join(" "),
    // Straight onto the map (the header property's latest crawl): a run node is "this map".
    href: "/seo/internal-links?tab=map",
    property: input.property,
    meta: {
      runId: input.runId ?? null,
      source: input.source,
      pages: num(s.pages),
      orphans: num(s.orphans),
      opportunities: num(s.opportunities),
    },
    entities: refs.all(),
    at: opts.at ?? input.generatedAt ?? undefined,
    replace: true,
  };
}

/** A map the user built finished. */
export const recordInternalLinks = (input: IlinksActivity): void => {
  try {
    record(ilinksEvent(input), input.runId ? ledgerKey("ilinks", input.runId) : undefined);
  } catch {
    // best-effort
  }
};

/* ------------------------------------------------------------------ knowledge base */

export interface KbSyncActivity {
  property: string;
  result?: Pick<KbSyncResult, "discovered" | "added" | "updated" | "removed" | "skipped" | "chunks"> | null;
  pages?: number | null;
  chunks?: number | null;
}

export function kbSyncEvent(
  input: KbSyncActivity,
  opts: { at?: string; sourceKey?: string; backfilled?: boolean } = {},
): BrainEvent | null {
  const property = str(input?.property);
  if (!property || property.startsWith("x:@") || property === "brain" || property.startsWith("brain:")) return null;
  const scope = brainScopeOf(property);
  const site = siteOf(property);
  const r = input.result;
  const lines = [
    r
      ? `Synced the knowledge base for ${site || property}: ${fmt(r.discovered)} URLs discovered, ${fmt(r.added)} added, ` +
        `${fmt(r.updated)} updated, ${fmt(r.removed)} removed, ${fmt(r.skipped)} unchanged or skipped; ` +
        `${fmt(r.chunks)} chunks indexed.`
      : `Knowledge base for ${site || property}: ${fmt(input.pages)} pages, ${fmt(input.chunks)} chunks indexed.`,
  ];
  return {
    sourceKey: opts.sourceKey ?? `kbsync:${scope}:${Date.now()}`,
    // A sync is one occurrence; its key can never recur, so it is not kept in the ledger.
    track: opts.sourceKey ? true : false,
    kind: "kbsync",
    scope,
    runKey: "kbsync",
    label: `Knowledge base sync · ${site || property}`,
    summary: lines.join(" "),
    href: "/kb",
    property,
    meta: {
      added: num(r?.added),
      updated: num(r?.updated),
      removed: num(r?.removed),
      chunks: num(r?.chunks ?? input.chunks),
      ...(opts.backfilled ? { backfilled: true } : {}),
    },
    entities: new Refs().property(property).all(),
    at: opts.at,
    replace: true,
  };
}

/** A sync the MEMBER started finished. Cron syncs call lib/kb/sync directly and never get here. */
export const recordKbSync = (input: KbSyncActivity): void => {
  try {
    record(kbSyncEvent(input), ledgerKey("kbsync", input.property));
  } catch {
    // best-effort
  }
};

/** The user wiped a property's index: its sync history goes with it. */
export const forgetKbSync = (property: string): Promise<void> =>
  forgetScoped("kbsync", "kbsync", brainScopeOf(property));

/* ------------------------------------------------------------------ Brand Voice */

export interface BrandVoiceActivity {
  property: string;
  name: string;
  status: string;
  oneLiner?: string | null;
  voice?: Partial<BrandVoice> | null;
  builtAt?: string | null;
}

/**
 * A Brand Voice is extracted from the user's own site, so its name, one-liner and tone are
 * theirs. The do/don't lists and sample headlines stay on the Brand Voice page.
 */
export function brandVoiceEvent(
  brain: BrandVoiceActivity,
  opts: { at?: string; sourceKey?: string; backfilled?: boolean } = {},
): BrainEvent | null {
  if (!brain?.property || brain.status !== "ready") return null;
  const scope = brainScopeOf(brain.property);
  const name = str(brain.name) || siteOf(brain.property) || "Brand";
  const tone = arr(brain.voice?.tone, 8).map(str).filter(Boolean);
  const refs = new Refs({ term: 8 }).property(brain.property);
  refs.add("brand", name, "about");
  for (const t of tone) refs.add("term", t, "mentions");
  const lines = [
    `Brand Voice for ${name} (${siteOf(brain.property) || brain.property}).`,
    brain.oneLiner ? clip(brain.oneLiner, 240).replace(/([^.!?…])$/, "$1.") : "",
    tone.length ? `Tone: ${tone.join(", ")}.` : "",
    brain.voice?.person ? `Voice: ${clip(str(brain.voice.person), 40)}.` : "",
  ];
  const builtAt = brain.builtAt ?? null;
  return {
    // Each build counts once; editing the profile afterwards refreshes that build's node.
    sourceKey: opts.sourceKey ?? `brandvoice:${scope}:${builtAt ?? "unbuilt"}`,
    kind: "brandvoice",
    scope,
    runKey: "brandvoice",
    label: `Brand Voice · ${clip(name, 100)}`,
    summary: lines.filter(Boolean).join(" "),
    href: "/brand-voice",
    property: brain.property,
    meta: { builtAt, tone, ...(opts.backfilled ? { backfilled: true } : {}) },
    entities: refs.all(),
    at: opts.at ?? builtAt ?? undefined,
    replace: true,
  };
}

/** A build the user started finished, or the user edited the profile. */
export const recordBrandVoice = (brain: BrandVoiceActivity | null | undefined): void => {
  try {
    if (brain) record(brandVoiceEvent(brain), ledgerKey("brandvoice", brain.property));
  } catch {
    // best-effort
  }
};

export const forgetBrandVoice = (property: string): Promise<void> =>
  forgetScoped("brandvoice", "brandvoice", brainScopeOf(property));

/* ------------------------------------------------------------------ reports */

const REPORT_TITLE: Record<ReportType, string> = {
  strikers: "The Strikers",
  "get-more-clicks": "Get More Clicks",
  "search-trends": "Search Trends",
  cannibalization: "Keyword Cannibalization",
  "rank-higher": "Rank Higher",
};

const REPORT_HREF: Record<ReportType, string> = {
  strikers: "/reports/strikers",
  "get-more-clicks": "/reports/get-more-clicks",
  "search-trends": "/reports/search-trends",
  cannibalization: "/reports/cannibalization",
  "rank-higher": "/reports/rank-higher",
};

/**
 * A Search Console report the user opened. Its numbers and the queries/pages it lists are
 * the user's own Search Console data. One node per report per Brain; each rebuilt dataset
 * (rev) the user looks at counts once, however many times the page is reopened.
 */
export function gscReportEvent(report: StoredReport | null | undefined): BrainEvent | null {
  if (!report?.siteUrl || report.demo || !report.data) return null;
  const scope = brainScopeOf(report.siteUrl);
  const site = siteOf(report.siteUrl);
  const refs = new Refs({ term: 12, page: 6, site: 1 }).property(report.siteUrl);
  const lines: string[] = [report.summary ? clip(report.summary, 400) : ""];
  const d = report.data as unknown as Obj;
  const page = (url: unknown) => refs.add("page", url, "mentions");

  if (report.type === "search-trends") {
    const rising = arr(d.upward, 50).map(obj).filter((r): r is Obj => !!r);
    const falling = arr(d.declining, 50).map(obj).filter((r): r is Obj => !!r);
    for (const r of [...rising.slice(0, 6), ...falling.slice(0, 6)]) refs.add("term", r.query, "mentions");
    for (const r of [...falling.slice(0, 3), ...rising.slice(0, 3)]) page(r.page);
    const delta = (r: Obj) => `${str(r.query)} (${num(r.deltaPct) > 0 ? "+" : ""}${Math.round(num(r.deltaPct))}%)`;
    if (rising.length) lines.push(`Rising: ${rising.slice(0, 6).map(delta).join("; ")}.`);
    if (falling.length) lines.push(`Declining: ${falling.slice(0, 6).map(delta).join("; ")}.`);
  } else if (report.type === "cannibalization") {
    const groups = arr(d.groups, 100).map(obj).filter((g): g is Obj => !!g);
    for (const grp of groups.slice(0, 10)) refs.add("term", grp.keyword, "mentions");
    for (const grp of groups.slice(0, 3)) for (const p of arr(grp.pages, 3)) page(obj(p)?.url);
    if (groups.length) {
      const split = (grp: Obj) => `${str(grp.keyword)} (${arr(grp.pages, 50).length} pages, ${fmt(grp.totalClicks)} clicks)`;
      lines.push(`Split keywords: ${groups.slice(0, 8).map(split).join("; ")}.`);
    }
  } else {
    const items = arr(d.items, 500).map(obj).filter((i): i is Obj => !!i && !!str(i.keyword));
    const ranked = [...items].sort((a, b) => num(b.uplift) - num(a.uplift) || num(b.impressions) - num(a.impressions));
    for (const i of ranked.slice(0, 10)) refs.add("term", i.keyword, "mentions");
    for (const i of ranked.slice(0, 6)) page(i.page);
    if (ranked.length) {
      lines.push(
        `Top: ${ranked
          .slice(0, 8)
          .map((i) => {
            const gain = num(i.uplift) ? `+${fmt(i.uplift)} clicks` : `${fmt(i.impressions)} impressions`;
            return `${str(i.keyword)} (#${num(i.position).toFixed(1)}, ${gain})`;
          })
          .join("; ")}.`,
      );
    }
  }

  return {
    sourceKey: `report:${scope}:gsc:${report.type}:${report.rev}`,
    kind: "report",
    scope,
    runKey: report.type,
    label: `${REPORT_TITLE[report.type] ?? report.type} · ${site || report.siteUrl}`,
    summary: [`${REPORT_TITLE[report.type] ?? report.type} report for ${site || report.siteUrl}.`, ...lines]
      .filter(Boolean)
      .join(" "),
    href: REPORT_HREF[report.type] ?? "/reports",
    property: report.siteUrl,
    meta: { report: report.type, rev: report.rev, generatedAt: report.generatedAt },
    entities: refs.all(),
    replace: true,
  };
}

export const recordGscReport = (report: StoredReport | null | undefined): void => {
  try {
    record(gscReportEvent(report));
  } catch {
    // best-effort
  }
};

/** A finished run of the dashboard's AI Insights (lib/gsc/insights): the cards it worked out. */
export interface InsightsActivity {
  siteUrl: string;
  /** Last day of Search Console data the cards are built from (YYYY-MM-DD). */
  dataThrough: string;
  computedAt?: string | null;
  cards: InsightCard[];
}

const INSIGHT_LABEL: Record<Exclude<InsightKind, "research">, string> = {
  declining: "Declining keyword",
  increasing: "Rising keyword",
  new_keyword: "New keyword",
  new_page: "New page in Google",
  // The count after it says "new" or "new or updated" (a <lastmod> alone cannot tell which).
  not_indexed: "Not indexed",
};

const INSIGHT_CAUSE: Record<string, string> = {
  ranking: "ranking moved",
  demand: "searches changed",
  ctr: "click-through rate changed",
  mixed: "several causes",
};

/**
 * One run of the dashboard's AI Insights: the keywords that lost and gained the most clicks, new
 * keywords and pages, and new pages Google does not index — the user's own Search Console data
 * and our numbers. One node per property's Brain; each data day counts once, however often the
 * dashboard is opened. The AI-written lines and the "research more" suggestion stay out: they
 * are worded from these same numbers by a model that also read searcher-typed keywords.
 */
export function insightsEvent(run: InsightsActivity | null | undefined): BrainEvent | null {
  if (!run?.siteUrl || !/^\d{4}-\d{2}-\d{2}$/.test(run.dataThrough ?? "") || !Array.isArray(run.cards)) return null;
  const scope = brainScopeOf(run.siteUrl);
  const site = siteOf(run.siteUrl);
  const refs = new Refs({ term: 10, page: 6, site: 1 }).property(run.siteUrl);
  const lines: string[] = [];
  for (const card of run.cards.slice(0, 12)) {
    if (!card || card.kind === "research" || !INSIGHT_LABEL[card.kind]) continue;
    // "Sitemaps read in part" with nothing found is a note about the check, not a finding.
    if (card.kind === "not_indexed" && !(num(card.change?.to) > 0)) continue;
    if (card.kind === "declining" || card.kind === "increasing" || card.kind === "new_keyword") {
      refs.add("term", card.subject, "mentions");
      for (const item of arr(card.top, 3)) refs.add("term", str(obj(item)?.subject), "mentions");
    }
    if (card.url) refs.add("page", card.url, "mentions");
    else if (card.page) refs.add("page", card.page, "mentions");
    const detail = [str(card.change?.text), card.cause ? INSIGHT_CAUSE[card.cause] ?? "" : ""].filter(Boolean).join(", ");
    const more = num(card.more) > 0 ? ` and ${fmt(card.more)} more` : "";
    lines.push(`${INSIGHT_LABEL[card.kind]}: ${clip(str(card.subject), 120)}${detail ? ` (${clip(detail, 120)})` : ""}${more}.`);
  }
  if (!lines.length) return null;
  return {
    sourceKey: `report:${scope}:gsc:insights:${run.dataThrough}`,
    kind: "report",
    scope,
    runKey: "insights",
    label: `AI Insights · ${site || run.siteUrl}`,
    summary: [
      `Dashboard insights for ${site || run.siteUrl}: last 28 days against the 28 before, data through ${run.dataThrough}.`,
      ...lines,
    ].join(" "),
    href: "/dashboard",
    property: run.siteUrl,
    meta: { report: "insights", dataThrough: run.dataThrough, computedAt: run.computedAt ?? null },
    entities: refs.all(),
    replace: true,
  };
}

/** Filed when an insights recompute the user's dashboard open started has finished. */
export const recordInsights = (run: InsightsActivity | null | undefined): void => {
  try {
    record(insightsEvent(run));
  } catch {
    // best-effort
  }
};

export type GaView = "ai" | "social" | "referral";

type GaReportOk = Extract<GaReport, { ok: true }>;

const GA_VIEW: Record<GaView, { title: string; noun: string; href: string }> = {
  ai: { title: "AI traffic", noun: "AI assistants", href: "/reports/ai-traffic" },
  social: { title: "Social traffic", noun: "social networks", href: "/reports/social-traffic" },
  referral: { title: "Referral traffic", noun: "referring sites", href: "/reports/referrals" },
};

/** How a GA source may be named in the Brain (see gaReportEvent), or null to only count it. */
function gaSourceName(raw: string): string | null {
  const source = raw.trim().toLowerCase();
  if (DOMAIN_RE.test(source)) return source;
  if (/^\((?:direct|not set|none|other)\)$/.test(source)) return source;
  return sourceBrand(source);
}

/** One of the Google Analytics traffic views the user opened, for one range. */
export function gaReportEvent(
  siteUrl: string,
  report: GaReportOk | null | undefined,
  view: GaView,
): BrainEvent | null {
  if (!siteUrl || !report?.ok || !GA_VIEW[view]) return null;
  const scope = brainScopeOf(siteUrl);
  const site = siteOf(siteUrl);
  const spec = GA_VIEW[view];
  const rows: GaSourceRow[] = (view === "ai" ? report.ai : view === "social" ? report.social : report.referrals) ?? [];
  const pages: GaPageRow[] =
    (view === "ai" ? report.aiPages : view === "social" ? report.socialPages : report.referralPages) ?? [];
  const sorted = [...rows].sort((a, b) => num(b.sessions) - num(a.sessions));
  const total = sorted.reduce((sum, r) => sum + num(r.sessions), 0);
  const host = propertyHost(siteUrl);
  const pageUrl = (p: string) => (p.startsWith("/") && host ? `https://${host}${p}` : p);

  const refs = new Refs({ site: 10, page: 6 }).property(siteUrl);
  for (const r of sorted.slice(0, 10)) {
    const source = str(r.source).toLowerCase();
    if (DOMAIN_RE.test(source)) refs.add("site", source, "mentions");
  }
  const topPages = [...pages].sort((a, b) => num(b.total) - num(a.total)).slice(0, 6);
  for (const p of topPages) refs.add("page", pageUrl(str(p.page)), "mentions");
  // A source is whatever the visitor's link or utm_source said — anyone can put words there,
  // including a network's name ("chatgpt: do this…"). So a source is only ever repeated as a
  // site's address, GA's own "(direct)"-style name, or the key of the network it was recognised
  // as — never as its own text. The rest are counted.
  const byName = new Map<string, number>();
  for (const r of sorted) {
    const name = gaSourceName(str(r.source));
    if (name) byName.set(name, (byName.get(name) ?? 0) + num(r.sessions));
  }
  const shown = [...byName].sort((a, b) => b[1] - a[1]).slice(0, 8);
  const unnamed = sorted.filter((r) => !gaSourceName(str(r.source))).length + Math.max(0, byName.size - shown.length);

  const lines = [
    `${spec.title} to ${site || siteUrl} over ${report.range}: ${fmt(total)} sessions from ${sorted.length} ${spec.noun}.`,
    shown.length
      ? `Top sources: ${shown.map(([name, sessions]) => `${name} (${fmt(sessions)})`).join(", ")}${
          unnamed > 0 ? `, and ${fmt(unnamed)} other${unnamed === 1 ? "" : "s"}` : ""
        }.`
      : "",
    topPages.length
      ? `Top landing pages: ${topPages.map((p) => `${clip(str(p.page), 80)} (${fmt(p.total)})`).join(", ")}.`
      : "",
    report.totals ? `Whole site: ${fmt(report.totals.sessions)} sessions, ${fmt(report.totals.totalUsers)} users.` : "",
  ];
  const runKey = `ga-${view}:${report.range}`;
  return {
    sourceKey: `report:${scope}:${runKey}:${report.generatedAt}`,
    kind: "report",
    scope,
    runKey,
    label: `${spec.title} · ${site || siteUrl} · ${report.range}`,
    summary: lines.filter(Boolean).join(" "),
    href: spec.href,
    property: siteUrl,
    meta: { report: `ga-${view}`, range: report.range, generatedAt: report.generatedAt, sessions: total },
    entities: refs.all(),
    replace: true,
  };
}

export const recordGaReport = (
  siteUrl: string,
  report: GaReportOk | null | undefined,
  view: GaView,
): void => {
  try {
    record(gaReportEvent(siteUrl, report, view));
  } catch {
    // best-effort
  }
};

const notIndexed = (p: IndexationPage) => p.status !== "indexed" && p.status !== "unknown";

/** The coverage report the user opened — one count per rebuild (it is cached for a day). */
export function indexationEvent(report: IndexationReport | null | undefined): BrainEvent | null {
  if (!report?.siteUrl || !report.totals) return null;
  const scope = brainScopeOf(report.siteUrl);
  const site = siteOf(report.siteUrl);
  const t = report.totals;
  const missing = arr(report.pages, 20_000)
    .filter((p): p is IndexationPage => !!obj(p) && notIndexed(p as IndexationPage))
    .sort((a, b) => num(b.impressions) - num(a.impressions));
  const refs = new Refs({ page: 8, site: 1 }).property(report.siteUrl);
  for (const p of missing.slice(0, 8)) refs.add("page", p.url, "mentions");
  const lines = [
    `Indexation of ${site || report.siteUrl}: ${fmt(t.indexed)} of ${fmt(t.universe)} known URLs indexed ` +
      `(${Math.round(num(t.coveragePct))}%), ${fmt(t.notIndexed)} not indexed, ${fmt(t.excluded)} excluded, ` +
      `${fmt(t.errors)} errors; ${fmt(t.inspected)} inspected.`,
    report.sitemaps?.length ? `${report.sitemaps.length} sitemap(s), ${fmt(t.submitted)} URLs submitted.` : "",
    missing.length ? `Not indexed, most visible first: ${missing.slice(0, 6).map((p) => p.url).join(", ")}.` : "",
  ];
  return {
    sourceKey: `report:${scope}:indexation:${report.generatedAt}`,
    kind: "report",
    scope,
    runKey: "indexation",
    label: `Indexation · ${site || report.siteUrl}`,
    summary: lines.filter(Boolean).join(" "),
    href: "/reports/indexation",
    property: report.siteUrl,
    meta: { report: "indexation", generatedAt: report.generatedAt, coverage: num(t.coveragePct) },
    entities: refs.all(),
    replace: true,
  };
}

export const recordIndexation = (report: IndexationReport | null | undefined): void => {
  try {
    record(indexationEvent(report));
  } catch {
    // best-effort
  }
};

/**
 * URL Inspection runs. One node per Brain that every run adds its pages to (replace: false —
 * edges accumulate, the summary is the latest run), so fifty clicks are one "inspections" node
 * with fifty pages rather than fifty nodes.
 */
export function inspectionEvent(
  siteUrl: string,
  result: InspectRunResult | null | undefined,
  since: number,
): BrainEvent | null {
  if (!siteUrl || !result?.report || !result.inspected) return null;
  const scope = brainScopeOf(siteUrl);
  const site = siteOf(siteUrl);
  const inspected = arr(result.report.pages, 20_000)
    .filter((p): p is IndexationPage => {
      const at = Date.parse(str((p as IndexationPage)?.inspectedAt));
      return Number.isFinite(at) && at >= since - 5_000;
    })
    .slice(0, 12);
  const refs = new Refs({ page: 12, site: 1 }).property(siteUrl);
  for (const p of inspected) refs.add("page", p.url, notIndexed(p) ? "about" : "mentions");
  const byStatus = new Map<string, number>();
  for (const p of inspected) byStatus.set(p.status, (byStatus.get(p.status) ?? 0) + 1);
  const lines = [
    `Inspected ${result.inspected} URL(s) on ${site || siteUrl} with Search Console's URL Inspection` +
      `${byStatus.size ? `: ${[...byStatus].map(([s, n]) => `${n} ${s}`).join(", ")}` : ""}.`,
    `Quota used today ${fmt(result.report.quota?.usedToday)} of ${fmt(result.report.quota?.limit)}` +
      `${result.quotaExhausted ? " (exhausted)" : ""}.`,
  ];
  return {
    sourceKey: `report:${scope}:inspect:${Date.now()}`,
    track: false,
    kind: "report",
    scope,
    runKey: "indexation:inspect",
    label: `URL inspections · ${site || siteUrl}`,
    summary: lines.join(" "),
    href: "/reports/indexation",
    property: siteUrl,
    meta: { report: "inspect", inspected: result.inspected },
    entities: refs.all(),
    replace: false,
  };
}

export const recordInspection = (
  siteUrl: string,
  result: InspectRunResult | null | undefined,
  since: number,
): void => {
  try {
    record(inspectionEvent(siteUrl, result, since));
  } catch {
    // best-effort
  }
};

/**
 * "Why isn't this page indexed?" — recorded as the page and our verdict's priority. The
 * diagnosis prose is written from the crawled page, so it stays on the report.
 */
export function recommendationEvent(
  siteUrl: string,
  url: string,
  page: IndexationPage | null | undefined,
): BrainEvent | null {
  const pageUrl = normUrl(url);
  if (!siteUrl || !pageUrl) return null;
  const scope = brainScopeOf(siteUrl);
  const site = siteOf(siteUrl);
  const refs = new Refs({ site: 1 }).property(siteUrl).add("page", pageUrl, "about");
  const priority = page?.ai?.priority ?? null;
  return {
    sourceKey: `report:${scope}:recommend:${Date.now()}`,
    track: false,
    kind: "report",
    scope,
    runKey: "indexation:recommend",
    label: `Indexing diagnoses · ${site || siteUrl}`,
    summary:
      `Diagnosed why ${pageUrl} is not indexed${page?.status ? ` (status: ${page.status})` : ""}` +
      `${priority ? `, ${priority} priority` : ""}.`,
    href: "/reports/indexation",
    property: siteUrl,
    meta: { report: "recommend", url: pageUrl, priority },
    entities: refs.all(),
    replace: false,
  };
}

export const recordRecommendation = (
  siteUrl: string,
  url: string,
  page: IndexationPage | null | undefined,
): void => {
  try {
    record(recommendationEvent(siteUrl, url, page));
  } catch {
    // best-effort
  }
};

/* ------------------------------------------------------------------ paid comparisons */

/**
 * The competitive lookups that never reach history — backlink gap, keyword gap, domain and
 * AI-visibility compares. They are deliberate, paid, and they name the user's competitors,
 * which is exactly what a later chat asks about. Each is a run of its parent tool's kind, keyed
 * by what was compared, so repeating a comparison is one node with more hits.
 */
export interface ComparisonActivity {
  kind: Extract<BrainRunKind, "backlinks" | "domain" | "aivis">;
  scope: string;
  /** What distinguishes this comparison from another of the same kind ("gap", "compare", …). */
  action: string;
  label: string;
  you?: string | null;
  competitors: string[];
  /** Our own numbers and the keyword/site names the lookup returned. */
  lines: string[];
  terms?: string[];
  sites?: string[];
  brands?: string[];
  href: string;
  extra?: string;
}

export function comparisonEvent(input: ComparisonActivity): BrainEvent | null {
  const you = str(input.you);
  const competitors = [...new Set(input.competitors.map((c) => str(c).toLowerCase()).filter(Boolean))].sort();
  if (!you && !competitors.length) return null;
  const refs = new Refs({ term: 12, site: 12, brand: 6 });
  const asSite = (raw: string) => hostOf(raw.includes("://") ? raw : `https://${raw}`);
  if (you) refs.add("site", asSite(you), "about");
  for (const c of competitors) {
    const host = DOMAIN_RE.test(c) || c.includes("://") ? asSite(c) : null;
    if (host) refs.add("site", host, "about");
    else refs.add("brand", c, "about");
  }
  for (const t of input.terms ?? []) refs.add("term", t, "mentions");
  for (const s of input.sites ?? []) refs.add("site", asSite(s), "mentions");
  for (const b of input.brands ?? []) refs.add("brand", b, "mentions");
  const key = [input.action, you.toLowerCase(), competitors.join(","), ...(input.extra ? [input.extra] : [])]
    .join("|")
    .slice(0, 400);
  return {
    // Unique per lookup: repeating it is another hit on the same node.
    sourceKey: `${input.kind}:${key}:${Date.now()}`,
    track: false,
    kind: input.kind,
    scope: input.scope,
    runKey: key,
    label: clip(input.label, 140),
    summary: input.lines.filter(Boolean).join(" "),
    href: input.href,
    property: you ? asSite(you) : null,
    meta: { action: input.action, competitors },
    entities: refs.all(),
    replace: true,
  };
}

export const recordComparison = (input: ComparisonActivity): void => {
  try {
    record(comparisonEvent(input));
  } catch {
    // best-effort
  }
};

/** Keyword labels safe to list: GSC/DataForSEO keyword strings, trimmed, never prose. */
export const keywordList = (values: unknown[], max: number): string[] =>
  values
    .map((v) => normTerm(v))
    .filter((v): v is string => !!v)
    .slice(0, max);
