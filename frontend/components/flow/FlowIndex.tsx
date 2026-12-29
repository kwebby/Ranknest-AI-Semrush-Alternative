"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowUpRight, FileText, Images, Loader2, Plus, Table2, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { useProperty } from "@/components/providers/PropertyProvider";
import { Frame } from "@/components/v2/Frame";
import { PageTools } from "@/components/v2/PageTools";
import { Site, SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { timeAgo } from "@/lib/gsc/hooks";
import { ask, postJson } from "./ask";
import { CanvasPreview, KINDS } from "./CanvasPreview";
import { many } from "./words";

/**
 * /flow — the document list. Each row opens the node canvas at /flow/<seq>.
 *
 * `seq` is a short per-install counter used in the URL; `id` is the real key the
 * API deletes by.
 *
 * Two views of the same documents: the table (the default), and Canvases, a small drawing of each one.
 * The view is in the address (`?view=canvases`), so the tab comes back to it.
 */

interface FlowSummary {
  id: string;
  seq: number;
  name: string;
  property: string | null;
  nodeCount: number;
  updatedAt?: string;
}

type View = "table" | "canvases";
const VIEWS = [
  { value: "table" as const, label: "Table", icon: Table2 },
  { value: "canvases" as const, label: "Canvases", icon: Images },
];

/** "sc-domain:example.com" / "https://example.com/" → "example.com" */
const prettyProperty = (property: string) =>
  property
    .replace(/^sc-domain:/, "")
    .replace(/^https?:\/\//, "")
    .replace(/\/$/, "");

const NO_FLOWS: FlowSummary[] = [];

const SORT: SortColumns<FlowSummary> = {
  seq: { value: (f) => f.seq, first: "asc" },
  name: (f) => f.name,
  property: (f) => (f.property ? prettyProperty(f.property) : null),
  nodes: (f) => f.nodeCount,
  updated: (f) => f.updatedAt || null,
};

const DELETE_BTN = "inline-flex size-8 shrink-0 items-center justify-center rounded-md text-ink2 hover:bg-line hover:text-bad";

export function FlowIndex() {
  const router = useRouter();
  const pathname = usePathname();
  const view: View = useSearchParams().get("view") === "canvases" ? "canvases" : "table";
  const { selected } = useProperty();
  const [flows, setFlows] = useState<FlowSummary[] | null>(null);
  const [problem, setProblem] = useState<"load" | "create" | "delete" | null>(null);
  /** Why a new document couldn't be made, when the server said. */
  const [why, setWhy] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [asking, setAsking] = useState<FlowSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const sort = useTableSort(flows ?? NO_FLOWS, SORT);

  const load = useCallback(async () => {
    const json = (await fetch("/api/flow")
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)) as { flows?: FlowSummary[] } | null;
    if (json) setProblem((p) => (p === "load" ? null : p));
    else setProblem("load");
    // A list that's already showing stays if reading it again fails.
    setFlows((shown) => (json ? (json.flows ?? []) : shown));
  }, []);

  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);

  const create = async () => {
    setCreating(true);
    setProblem(null);
    try {
      const body = { property: selected?.siteUrl ?? null, name: "Untitled document" };
      const { data, problem: said } = await ask<{ flow?: { seq?: number } }>("/api/flow", "Couldn’t make a new document. Try again.", postJson(body));
      if (data?.flow?.seq) {
        router.push(`/flow/${data.flow.seq}`);
      } else {
        setWhy(said ?? null);
        setProblem("create");
      }
    } finally {
      setCreating(false);
    }
  };

  const remove = async (flow: FlowSummary) => {
    setDeleting(true);
    setProblem(null);
    const done = await fetch(`/api/flow?id=${flow.id}`, { method: "DELETE" })
      .then((r) => r.ok)
      .catch(() => false);
    if (done) await load();
    else setProblem("delete");
    setDeleting(false);
    setAsking(null);
  };

  // Only the address changes (useSearchParams follows it). router.replace would load the page again first.
  const setView = (next: View) => window.history.replaceState(null, "", next === "table" ? pathname : `${pathname}?view=${next}`);

  return (
    <>
      <Frame
        title="AI Flow"
        subtitle="Recent documents — each is a node canvas where AI researches, writes in your brand voice, links your pages, and edits in a full-screen editor."
        meta={flows?.length ? many(flows.length, "document") : undefined}
        actions={
          <button type="button" onClick={create} disabled={creating} className="rn-btn rn-btn-pri">
            {creating ? <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Plus aria-hidden />} New document
          </button>
        }
      >
        {problem && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-line2 bg-raise px-3 py-2.5 text-xs">
            <StatusMark tone="bad" wrap className="flex-1">
              {problem === "load"
                ? "Couldn’t read your documents. The app didn’t answer."
                : problem === "create"
                  ? (why ?? "Couldn’t make a new document. Try again.")
                  : "Couldn’t delete that document. It’s still here."}
            </StatusMark>
            {problem === "load" && (
              <button type="button" onClick={() => void load()} className="rn-btn rn-btn-sm">
                Try again
              </button>
            )}
          </div>
        )}

        {flows === null ? (
          problem !== "load" && (
            <div role="status" aria-label="Loading your documents" className="flex justify-center rounded-lg border border-line bg-panel py-16">
              <Loader2 aria-hidden className="h-5 w-5 animate-spin text-ink3 motion-reduce:animate-none" />
            </div>
          )
        ) : flows.length === 0 ? (
          <div className="rounded-lg border border-line bg-panel px-5 py-16 text-center text-ink2">
            <FileText aria-hidden className="mx-auto mb-3 h-7 w-7 text-ink3" strokeWidth={1.6} />
            <p className="text-xs">
              No documents yet. Click <b className="font-semibold text-ink">New document</b> to start.
            </p>
          </div>
        ) : view === "table" ? (
          <div className="overflow-hidden rounded-lg border border-line bg-panel">
            <div className="overflow-x-auto">
              <table className="rn-tbl min-w-[680px]">
                <thead>
                  <tr>
                    <SortableTh sort={sort} col="seq" className="w-[72px]">
                      <span aria-hidden>#</span>
                      <span className="sr-only">Number</span>
                    </SortableTh>
                    <SortableTh sort={sort} col="name" className="w-[40%]">
                      Document
                    </SortableTh>
                    <SortableTh sort={sort} col="property">Property</SortableTh>
                    <SortableTh sort={sort} col="nodes" align="right" className="w-[110px] text-right">
                      Nodes
                    </SortableTh>
                    <SortableTh sort={sort} col="updated" align="right" className="w-[140px] text-right">
                      Updated
                    </SortableTh>
                    <th className="w-24">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sort.rows.map((flow) => (
                    <tr key={flow.id} onClick={() => router.push(`/flow/${flow.seq}`)} className="cursor-pointer">
                      <td className="!h-[42px] tabular-nums text-ink3">{flow.seq}</td>
                      <td className="font-medium">
                        {/* The whole row opens it too. The link is for the keyboard and for a new tab. */}
                        <Link
                          href={`/flow/${flow.seq}`}
                          onClick={(e) => e.stopPropagation()}
                          className="text-ink [overflow-wrap:anywhere] hover:text-acc-ink"
                        >
                          {flow.name}
                        </Link>
                      </td>
                      <td className="text-ink2">
                        {flow.property ? <Site site={flow.property} className="align-middle">{prettyProperty(flow.property)}</Site> : "—"}
                      </td>
                      <td className="text-right tabular-nums text-ink2">{flow.nodeCount}</td>
                      <td className="text-right whitespace-nowrap text-ink2">{flow.updatedAt ? timeAgo(flow.updatedAt) : "—"}</td>
                      <td>
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setAsking(flow);
                            }}
                            title="Delete"
                            aria-label={`Delete ${flow.name}`}
                            className={DELETE_BTN}
                          >
                            <Trash2 aria-hidden className="h-[15px] w-[15px]" />
                          </button>
                          <ArrowUpRight aria-hidden className="mx-1 h-[15px] w-[15px] shrink-0 text-ink3" />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <>
            <ul aria-label="What the colours mean" className="flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] text-ink2">
              {KINDS.map((k) => (
                <li key={k.label} className="inline-flex items-center gap-1.5">
                  <span aria-hidden className="size-[9px] rounded-sm" style={{ background: k.tone }} />
                  {k.label}
                </li>
              ))}
            </ul>
            <ul className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(250px,100%),1fr))]">
              {sort.rows.map((flow) => (
                <li key={flow.id} className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-panel">
                  <Link href={`/flow/${flow.seq}`} aria-label={`Open ${flow.name}`} className="block focus-visible:-outline-offset-2">
                    <CanvasPreview id={flow.id} version={flow.updatedAt ?? ""} />
                  </Link>
                  <div className="flex items-start gap-2 border-t border-line py-2 pr-2 pl-3.5">
                    <div className="min-w-0 flex-1 py-0.5">
                      <Link href={`/flow/${flow.seq}`} title={flow.name} className="block truncate text-xs font-medium text-ink hover:text-acc-ink">
                        {flow.name}
                      </Link>
                      <span className="mt-1 flex min-w-0 items-center gap-1.5 text-[11px] text-ink2">
                        <SiteIcon site={flow.property} size={14} />
                        <span className="truncate">
                          {[
                            flow.property ? prettyProperty(flow.property) : "No property",
                            many(flow.nodeCount, "node"),
                            flow.updatedAt ? timeAgo(flow.updatedAt) : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </span>
                    </div>
                    <button type="button" onClick={() => setAsking(flow)} title="Delete" aria-label={`Delete ${flow.name}`} className={DELETE_BTN}>
                      <Trash2 aria-hidden className="h-[15px] w-[15px]" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </Frame>

      {!!flows?.length && <PageTools views={VIEWS} view={view} onView={setView} />}

      {asking && (
        <ConfirmDialog
          title={`Delete “${asking.name}”?`}
          detail={`Its canvas goes with it: ${many(asking.nodeCount, "node")}. This can’t be undone.`}
          busy={deleting}
          onConfirm={() => void remove(asking)}
          onCancel={() => setAsking(null)}
        />
      )}
    </>
  );
}
