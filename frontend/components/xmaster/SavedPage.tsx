"use client";

/**
 * Saved ideas and drafts, on one timeline.
 *
 * Ideas and drafts are the same thing at different stages — something you decided was worth
 * keeping — so splitting them across two screens means checking two places to answer "what have
 * I got lined up". They share a timeline, newest first, grouped by day.
 *
 * Ideas carry their age prominently: they are written from what was live at the time, so a
 * week-old idea about a trend is a different proposition from a week-old draft.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Bookmark, CalendarDays, Check, Columns3, ListTree, PencilLine, Trash2 } from "lucide-react";
import { RowActions } from "@/components/actions/RowActions";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Segmented } from "@/components/v2/Segmented";
import { StatusMark } from "@/components/v2/StatusMark";
import type { XDraft, XIdea } from "@/lib/x/types";
import { discardDraftWork } from "./composer/work";
import { dayId, draftStage } from "./logic";
import { draftItem, ideaItem } from "./rowItems";
import { read, remove, send } from "./send";
import { Button, Card, ConfirmDialog, Dialog, Empty, Field, IconButton, inputClass, Lane, Lanes, Notice, Pagination, Spinner, timeAgo } from "./ui";
import { useChoice } from "./useChoice";
import { useDelete } from "./useDelete";
import { useXProfile } from "./useXProfile";
import { XText } from "./XPostPreview";
import { profileHref, XShell, XWaiting } from "./XShell";

type Filter = "all" | "idea" | "draft";
const FILTER_KEYS: readonly Filter[] = ["all", "idea", "draft"];
const FILTER_NAMES: Record<Filter, string> = { all: "All", idea: "Ideas", draft: "Drafts" };

const VIEWS: PageView<"timeline" | "board">[] = [
  { value: "timeline", label: "Timeline", icon: ListTree },
  { value: "board", label: "Pipeline", icon: Columns3 },
];

type Row =
  | { kind: "idea"; at: string; idea: XIdea }
  | { kind: "draft"; at: string; draft: XDraft };

const PAGE_SIZE = 12;

export function SavedPage({ handle }: { handle: string }) {
  const { profile, owner, property, loading } = useXProfile(handle);
  const [ideas, setIdeas] = useState<XIdea[]>([]);
  const [drafts, setDrafts] = useState<XDraft[]>([]);
  const [filter, setFilter] = useChoice<Filter>("show", FILTER_KEYS, "all");
  const [view, setView] = useChoice("view", ["timeline", "board"] as const, "timeline");
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<XIdea | null>(null);
  const [editText, setEditText] = useState("");
  const [editTitle, setEditTitle] = useState("");
  const [busy, setBusy] = useState(false);
  // Why the edit that's open wasn't saved. It stays open, so nothing typed is lost.
  const [editProblem, setEditProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [i, d] = await Promise.all([
      read<{ ideas?: XIdea[] }>(`/api/x/ideas?property=${encodeURIComponent(property)}&saved=1`),
      read<{ drafts?: XDraft[] }>(`/api/x/drafts?property=${encodeURIComponent(property)}`),
    ]);
    if (i) setIdeas(i.ideas ?? []);
    if (d) setDrafts(d.drafts ?? []);
  }, [property]);

  useEffect(() => { if (property) void load(); }, [property, load]);

  const deletion = useDelete<Row>(async (r) => {
    if (r.kind === "idea") {
      const done = await send("PATCH", "/api/x/ideas", { id: r.idea.id, saved: false, status: "dismissed" });
      if (!done.ok) return done.reason;
      setIdeas((all) => all.filter((x) => x.id !== r.idea.id));
    } else {
      const reason = await remove(`/api/x/drafts?id=${r.draft.id}`);
      if (reason) return reason;
      // Unsaved changes to it go too, so the composer can't offer them again.
      discardDraftWork(r.draft.property, r.draft.id);
      setDrafts((all) => all.filter((x) => x.id !== r.draft.id));
    }
    void load();
    return null;
  });

  const all = useMemo(() => {
    const out: Row[] = [
      ...ideas.map((idea) => ({ kind: "idea" as const, at: idea.createdAt, idea })),
      ...drafts.map((draft) => ({
        kind: "draft" as const,
        at: draft.scheduledAt ?? draft.updatedAt ?? draft.createdAt,
        draft,
      })),
    ];
    return out.sort((a, b) => (a.at < b.at ? 1 : -1));
  }, [ideas, drafts]);
  const rows = useMemo(() => all.filter((r) => filter === "all" || r.kind === filter), [all, filter]);

  const shown = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  /** Group into day headings, which is what makes it read as a timeline rather than a list. */
  const grouped = useMemo(() => {
    const map = new Map<string, Row[]>();
    for (const r of shown) {
      const key = r.at ? new Date(r.at).toDateString() : "No date";
      const list = map.get(key);
      if (list) list.push(r);
      else map.set(key, [r]);
    }
    return [...map.entries()];
  }, [shown]);

  async function saveIdea() {
    if (!editing) return;
    setBusy(true);
    setEditProblem(null);
    try {
      // Ideas have no PUT of their own; the composer owns full editing, so this writes the
      // edited body back through the same PATCH the board uses for save/dismiss.
      const r = await send("PATCH", "/api/x/ideas", { id: editing.id, saved: true, body: editText, title: editTitle });
      if (!r.ok) {
        setEditProblem(`Not saved. ${r.reason}`);
        return;
      }
      setEditing(null);
      await load();
    } finally { setBusy(false); }
  }

  if (!profile) return <XWaiting handle={handle} loading={loading} />;

  const keyOf = (r: Row) => `${r.kind}-${r.kind === "idea" ? r.idea.id : r.draft.id}`;
  const titleOf = (r: Row) => (r.kind === "idea" ? r.idea.title : (r.draft.title ?? "Untitled draft"));
  const bodyOf = (r: Row) =>
    r.kind === "idea"
      ? (r.idea.body ?? r.idea.title)
      : r.draft.tweets.map((t) => t.text).filter(Boolean).join("\n\n");
  const stageOf = (r: Row) => (r.kind === "idea" ? "saved" : draftStage(r.draft));
  const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

  const buttons = (r: Row) => (
    <div className="flex shrink-0 items-center gap-0.5">
      <RowActions item={() => (r.kind === "idea" ? ideaItem(r.idea) : draftItem(r.draft))} alwaysVisible />
      <Link
        href={`${profileHref(handle, "compose")}?${r.kind === "idea" ? `idea=${r.idea.id}` : `draft=${r.draft.id}`}`}
        aria-label={`Open ${titleOf(r)} in the composer`}
        className="rn-btn rn-btn-sm mx-1"
      >
        Open
      </Link>
      {r.kind === "idea" && (
        <IconButton
          label={`Edit ${titleOf(r)}`}
          title="Edit inline"
          onClick={() => {
            setEditProblem(null);
            setEditing(r.idea);
            setEditTitle(r.idea.title);
            setEditText(r.idea.body ?? r.idea.title);
          }}
        >
          <PencilLine aria-hidden />
        </IconButton>
      )}
      <IconButton label={`Discard ${titleOf(r)}`} title="Discard" onClick={() => deletion.ask(r)}>
        <Trash2 aria-hidden />
      </IconButton>
    </div>
  );

  const heading = (r: Row) => (
    <>
      <span className="text-ink3">#{r.kind === "idea" ? r.idea.seq : r.draft.seq}</span> {titleOf(r)}
    </>
  );

  const status = (r: Row) => {
    const stage = stageOf(r);
    return (
      <>
        <span className="rn-tag">{r.kind === "idea" ? "idea" : r.draft.kind}</span>
        <span className="text-[11px]">
          <StatusMark tone={stage === "published" ? "ok" : "off"}>
            {stage === "published" ? "Published" : stage === "planned" ? `Planned, ${time(r.at)}` : stage === "draft" ? "Draft, no date" : "Saved idea"}
          </StatusMark>
        </span>
        <span className="text-[11px] text-ink3">
          {/* "3h ago" has no meaning for a time still to come. */}
          {Date.parse(r.at) > Date.now() ? new Date(r.at).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : timeAgo(r.at)}
        </span>
      </>
    );
  };

  const board = rows.length > 0 && view === "board";
  return (
    <>
      <PageTools
        views={rows.length > 0 ? VIEWS : undefined}
        view={view}
        onView={setView}
        ask={`Which of my saved X ideas and drafts for @${profile.handle} should go out next?`}
      />
      <XShell
        profile={profile}
        owner={owner}
        title="Saved"
        subtitle="Ideas you kept and drafts you wrote, newest first."
        flush={board}
        actions={
          <Segmented
            label="Show"
            options={FILTER_KEYS.map((f) => ({
              value: f,
              label: `${FILTER_NAMES[f]} ${f === "all" ? all.length : all.filter((r) => r.kind === f).length}`,
            }))}
            value={filter}
            onChange={(f) => { setFilter(f); setPage(0); }}
          />
        }
      >
        {rows.length === 0 ? (
          <Empty
            title="Nothing saved yet"
            action={<Link href={profileHref(handle, "ideas")} className="rn-btn rn-btn-pri">Go to Ideas</Link>}
          >
            Bookmark an idea on the Ideas board, or save a draft in the composer, and it shows up here.
          </Empty>
        ) : board ? (
          <Lanes>
            {([["saved", "Saved idea"], ["draft", "Draft"], ["planned", "Planned"], ["published", "Published"]] as const).map(([stage, label]) => {
              const mine = rows.filter((r) => stageOf(r) === stage);
              return (
                <Lane key={stage} title={label} count={mine.length} wide>
                  {mine.map((r) => (
                    <Card key={keyOf(r)} as="article" padded={false} className="flex flex-col gap-1.5 py-2.5 pr-2 pl-3">
                      <h3 className="font-medium [overflow-wrap:anywhere]">{heading(r)}</h3>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">{status(r)}</div>
                      <p className="line-clamp-2 text-[11px] leading-4 text-ink2 [overflow-wrap:anywhere]">
                        <XText>{bodyOf(r)}</XText>
                      </p>
                      <div className="-ml-1.5">{buttons(r)}</div>
                    </Card>
                  ))}
                </Lane>
              );
            })}
          </Lanes>
        ) : (
          <>
            {grouped.map(([day, items]) => {
              const date = day === "No date" ? null : new Date(day);
              const name = date ? date.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" }) : day;
              return (
                <section key={day} aria-label={name} className="flex flex-col gap-2 text-xs">
                  <div className="flex items-center gap-2.5">
                    <CalendarDays className="size-3.5 shrink-0 text-ink3" aria-hidden />
                    <h2 className="font-semibold whitespace-nowrap">{name}</h2>
                    {date && dayId(date) === dayId(new Date()) && <span className="text-[11px] font-semibold text-acc-ink">Today</span>}
                    <span aria-hidden className="h-px flex-1 bg-line" />
                  </div>

                  {items.map((r) => {
                    const body = bodyOf(r);
                    return (
                      <Card key={keyOf(r)} as="article" padded={false} className="flex flex-col gap-2 py-2.5 pr-2.5 pl-4">
                        {/* Wraps in a small window, so the actions drop under the title instead of
                            squeezing it to a few letters. */}
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-1">
                            <h3 className="text-[13px] leading-5 font-semibold [overflow-wrap:anywhere]">{heading(r)}</h3>
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">{status(r)}</div>
                          </div>
                          {buttons(r)}
                        </div>
                        {body && (
                          <p className="line-clamp-3 max-w-[110ch] leading-[18px] whitespace-pre-wrap text-ink2 [overflow-wrap:anywhere]">
                            <XText>{body}</XText>
                          </p>
                        )}
                      </Card>
                    );
                  })}
                </section>
              );
            })}
            <Pagination page={page} pageSize={PAGE_SIZE} total={rows.length} onPage={setPage} />
          </>
        )}

        {!board && (
          <p className="flex items-start gap-1.5 text-[11px] leading-4 text-ink2">
            <Bookmark className="mt-0.5 size-3 shrink-0" aria-hidden />
            An idea is written for the moment it was generated in, so an old one may be about
            something that has passed.
          </p>
        )}
      </XShell>

      {editing && (
        <Dialog title={`Edit idea #${editing.seq}`} onClose={() => setEditing(null)} busy={busy}>
          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto p-4">
            <Field label="Title">
              <input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} placeholder="Title" className={inputClass} />
            </Field>
            <Field label="Text">
              <textarea value={editText} onChange={(e) => setEditText(e.target.value)} rows={9} className={`${inputClass} text-[13px] leading-5`} />
            </Field>
            {editProblem && <Notice tone="bad">{editProblem}</Notice>}
            <div className="flex justify-end gap-2">
              <Button onClick={() => setEditing(null)} disabled={busy}>Cancel</Button>
              <Button variant="primary" onClick={() => void saveIdea()} disabled={busy} aria-busy={busy || undefined}>
                {busy ? <Spinner /> : <Check aria-hidden />} Save
              </Button>
            </div>
          </div>
        </Dialog>
      )}

      {deletion.item && (
        <ConfirmDialog
          title={deletion.item.kind === "idea" ? "Discard this idea?" : "Delete this draft?"}
          detail={
            deletion.item.kind === "idea"
              ? "It leaves your saved list. Anything you already wrote from it is unaffected."
              : "The draft and its calendar slot are removed. If it was already published, the indexed copy stays in your brain."
          }
          confirmLabel="Discard"
          busy={deletion.busy}
          onCancel={deletion.cancel}
          onConfirm={() => void deletion.confirm()}
        >
          {deletion.problem && <Notice tone="bad">{deletion.problem}</Notice>}
        </ConfirmDialog>
      )}
    </>
  );
}
