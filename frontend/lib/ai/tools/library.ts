/**
 * The Library from AI chat: save a table as a CSV (export_table) and find what was made before
 * (library_search). Both work in the chat's Brain only — a file is filed under it, and a search
 * lists it — exactly like the Library page with that property selected.
 *
 * export_table saves either the FULL table behind an earlier tool result in the same conversation
 * (runTool keeps it server-side: the model only ever saw a few rows) or a table the model writes
 * as CSV. A tool that keeps no full table leaves only the rows it showed, and the result says so;
 * a sample (demo) result leaves nothing to save, and the result says why.
 * Either way it goes through lib/csv (formula-safe), because these files leave the app.
 *
 * Server-only.
 */

import { parseCsv } from "@/lib/csv";
import { LIBRARY_KINDS, LIBRARY_SOURCES, type LibraryItem, type LibraryKind, type LibrarySource } from "@/lib/library/types";
import { artifact, asData, clean, define, hint, int, libraryHref, num, recallTable, rememberedTables, scopeOf, shortDate, str } from "./kit";
import { services } from "./services";
import type { ToolParameterSchema } from "./types";

/** Rows a CSV written by the model may carry: a table, not a data dump. */
const MODEL_CSV_ROWS = 5000;

const exportParams: ToolParameterSchema = {
  type: "object",
  properties: {
    title: { type: "string", description: "The file's title in the Library, e.g. \"kelmio.example keyword ideas\"." },
    from_tool: {
      type: "string",
      description: "Save the full table behind the latest result of this tool in this chat (e.g. keyword_research, gsc_strikers, audit_report).",
    },
    section: {
      type: "string",
      description: "audit_report only: which section's table (issues, pages, summary, links, images, security, sitemap, geo, cwv) — one read earlier in this chat. Default: the section read last.",
    },
    csv: { type: "string", description: "Or: the table as CSV text, first line the headers." },
  },
  required: ["title"],
};

export const exportTableTool = define("export_table", exportParams, async (args, ctx) => {
  const s = services();
  const fromTool = str(args.from_tool, args.fromTool, args.tool);
  const section = str(args.section);
  const csv = typeof args.csv === "string" ? args.csv : "";
  let headers: string[] = [];
  let rows: unknown[][] = [];
  let title = str(args.title);
  /** The table came from a tool that keeps only the rows it showed. */
  let partial = false;
  if (fromTool) {
    // "audit_report:issues" and from_tool + section name the same kept table.
    const key = section && !fromTool.includes(":") ? `${fromTool}:${section}` : fromTool;
    const kept = recallTable(ctx, key);
    if (!kept) {
      const have = rememberedTables(ctx);
      return hint(
        `No table from ${clean(key, 60)} in this chat to save.`,
        undefined,
        have.length ? `Tables this chat can save: ${have.join(", ")}.` : "Run the tool first (tables are kept until the app restarts), or pass the table as csv.",
      );
    }
    if (kept.demo) {
      return hint(
        `Not saved: the last ${clean(fromTool, 40)} result in this chat was sample data, not the user's — no DataForSEO login is set up.`,
        "/settings/keys",
        "Nothing was saved. Tell the user to connect DataForSEO in Settings → API keys & models and run it again; do not pass the sample rows as csv either.",
      );
    }
    headers = kept.headers;
    rows = kept.rows;
    partial = !!kept.partial;
    title ||= kept.title;
  } else if (csv.trim()) {
    const parsed = parseCsv(csv, { maxRows: MODEL_CSV_ROWS });
    headers = parsed.headers.map((h) => h.trim());
    rows = parsed.rows;
  } else {
    return hint("What should I save? Pass from_tool (a tool used earlier in this chat) or the table as csv.");
  }
  if (!headers.some(Boolean)) return hint("That table has no header line.");
  if (!rows.length) return hint("That table has no rows to save.");
  title = clean(title || "Table", 140);

  const registered = await s.registerLibraryCsv({
    title,
    headers,
    rows,
    origin: "chat",
    sourceKind: "chat",
    sourceId: ctx.conversationId ?? null,
    scope: scopeOf(ctx),
    property: ctx.siteUrl ?? null,
    meta: { fromTool: fromTool || null, rows: rows.length, columns: headers.length, ...(partial ? { partial: true } : {}) },
  });
  const item = registered.item;
  const href = libraryHref(item);
  const cell = (v: unknown): string | number => (typeof v === "number" && Number.isFinite(v) ? v : v == null ? "" : String(v).slice(0, 120));
  artifact(ctx, {
    id: `library:${item.id}`,
    kind: "csv",
    title: item.title,
    href,
    libraryId: item.id,
    ...(item.seq ? { librarySeq: item.seq } : {}),
    preview: {
      headers: headers.slice(0, 8).map((h) => String(h).slice(0, 60)),
      rows: rows.slice(0, 5).map((r) => (Array.isArray(r) ? r : []).slice(0, 8).map(cell)),
      rowCount: rows.length,
    },
  });
  return {
    raw: { libraryId: item.id, rows: rows.length, columns: headers.length, fromTool: fromTool || null, deduped: registered.deduped, ...(partial ? { partial: true } : {}) },
    summary: {
      headline: `Saved “${clean(item.title, 100)}” to the Library — ${int(rows.length)} rows × ${headers.length} columns${partial ? ", only the rows shown in chat" : ""}${item.seq ? ` (#${item.seq})` : ""}${registered.deduped ? " (already there)" : ""}`,
      ...(partial
        ? {
            note: `${clean(fromTool, 40)} keeps no full table, so this file holds only the ${int(rows.length)} rows its result showed, not the whole list. Tell the user so; the tool's own page exports everything.`,
          }
        : {}),
      link: { href, label: "Open in the Library" },
    },
  };
});

/* ───────────────────────────── library_search ───────────────────────────── */

const searchParams: ToolParameterSchema = {
  type: "object",
  properties: {
    q: { type: "string", description: "Words in the title. Omit for the newest items." },
    kind: { type: "string", enum: LIBRARY_KINDS, description: "Only files of this kind (pdf, csv, zip, image, doc, md, html)." },
    source: { type: "string", enum: LIBRARY_SOURCES, description: "Only: library (files), carousel, thumbnail, flow (AI Flow documents), x-asset." },
    limit: { type: "number", description: "How many (default 10, at most 25)." },
  },
};

/** Where an item opens in the app. */
const hrefOf = (item: LibraryItem): string => item.href ?? (item.source === "library" ? libraryHref(item) : "/library");

const KIND_WORD: Record<string, string> = { pdf: "PDF", csv: "CSV", zip: "zip", image: "image", doc: "document", md: "Markdown", html: "HTML" };

/**
 * The call that opens an item's contents (./docs.ts): a flow's or a carousel's own tool by its #,
 * library_read for everything else — with the source named, because a #12 can be a Library file,
 * AI Flow #12 and carousel #12 at once.
 */
function readCall(item: LibraryItem): string {
  const ref = item.seq ? { seq: item.seq } : { id: item.id };
  if (item.source === "flow" && item.seq) return `flow_read ${JSON.stringify({ seq: item.seq })}`;
  if (item.source === "carousel" && item.seq) return `carousel_read ${JSON.stringify({ seq: item.seq })}`;
  return `library_read ${JSON.stringify(item.source === "library" ? ref : { source: item.source, ...ref })}`;
}

export const librarySearchTool = define("library_search", searchParams, async (args, ctx) => {
  const s = services();
  const q = str(args.q, args.query, args.title);
  const kind = (LIBRARY_KINDS as readonly string[]).includes(String(args.kind)) ? (args.kind as LibraryKind) : null;
  const source = (LIBRARY_SOURCES as readonly string[]).includes(String(args.source)) ? (args.source as LibrarySource) : null;
  const limit = num(args.limit, 10, 1, 25);
  const listed = await s.listLibrary({ scope: scopeOf(ctx), q: q || null, kinds: kind ? [kind] : null, sources: source ? [source] : null, limit });
  if (!listed.items.length) {
    return hint(q ? `Nothing in this property's Library matches “${clean(q, 60)}”.` : "This property's Library is empty so far.", "/library");
  }
  const lines = listed.items.map(
    (item) =>
      `- ${item.seq ? `#${item.seq} ` : ""}${clean(item.title, 120)} · ${item.source === "library" ? (KIND_WORD[item.kind] ?? item.kind) : item.source} · ${shortDate(item.createdAt)} · open ${hrefOf(item)} · read ${readCall(item)}`,
  );
  return {
    raw: { count: listed.items.length, q: q || null, kind, source },
    summary: {
      headline: `${listed.items.length}${listed.nextCursor ? "+" : ""} item${listed.items.length === 1 ? "" : "s"} in the Library${q ? ` matching “${clean(q, 60)}”` : ""}${listed.database ? "" : " (database unavailable: recent files only)"}`,
      table: {
        columns: ["Title", "Kind", "Saved"],
        rows: listed.items.slice(0, 8).map((item) => [clean(item.title, 80), item.source === "library" ? item.kind : item.source, shortDate(item.createdAt)]),
      },
      // Titles can carry crawled or uploaded text: data. The tool's own words go before it.
      note: `To see what is inside one, open it with library_read / flow_read / carousel_read: each line ends with the exact call.\n${asData("LIBRARY ITEMS (links open them in the app)", lines.join("\n"))}`,
      link: { href: "/library", label: "Open the Library" },
    },
    // Every item listed, not the 8 rows the table shows, for "save that list".
    export: {
      title: q ? `Library items matching ${clean(q, 60)}` : "Library items",
      headers: ["#", "Title", "Kind", "Saved", "Opens at"],
      rows: listed.items.map((item) => [item.seq ?? null, item.title, item.source === "library" ? item.kind : item.source, item.createdAt, hrefOf(item)]),
    },
  };
});

export const libraryTools = [exportTableTool, librarySearchTool];
