"use client";

/**
 * The ideas board: posts, threads and videos, written by the model and edited by the user.
 *
 * Split by kind because a thread and a one-liner are different jobs with different constraints,
 * and mixing them into one feed makes the board unreadable. Each idea carries its draft inline
 * and is editable in place — the AI writes, the person decides.
 *
 * Scoring runs on the edited text, not the generated text, so the number always describes what
 * the user is actually about to post. Scoring is free.
 *
 * GENERATING COSTS MONEY (your AI model, and with live X data up to four trackers read). Only
 * the Generate buttons start it: never opening the page, a kind, a view or an idea. The kind and
 * view are in the address, so a browser tab reopens on them, and that must stay free. It asks the
 * price question first (lib/x/paid), unless it joins a run already going or gets one already made.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  Bookmark, Check, Columns3, ExternalLink, LayoutGrid, PenLine, Sparkles, Table2, Trash2,
} from "lucide-react";
import { RowActions } from "@/components/actions/RowActions";
import { useNarrow } from "@/components/dashboard/useNarrow";
import { SortableTh, useTableSort, type SortColumns } from "@/components/ui/SortableTh";
import { PageTools, type PageView } from "@/components/v2/PageTools";
import { Segmented } from "@/components/v2/Segmented";
import { SiteIcon } from "@/components/v2/SiteIcon";
import { StatusMark } from "@/components/v2/StatusMark";
import { MAX_LIVE_TRACKERS, postsUsd, POSTS_PER_TRACKER, searchUsd, upToUsd, usdWords } from "@/lib/x/shapes";
import type { XIdea } from "@/lib/x/types";
import { useXData } from "@/lib/x/useXData";
import { IDEA_STAGES, ideaStage, isStale } from "./logic";
import { ideaItem } from "./rowItems";
import { ScorePanel, type BothScores } from "./ScorePanel";
import {
  Button, Card, ConfirmDialog, Empty, Facts, Field, FOCUS, IconButton, inputClass, InspectorHead, InspectorSection, Lane, Lanes, Notice, Pagination, Spinner, timeAgo,
} from "./ui";
import { pageOf, reused, take, usePaid, type PaidView, type Result, type WithPaid } from "./paid";
import { PaidWork } from "./PaidWork";
import { read, send } from "./send";
import { useChoice } from "./useChoice";
import { useDelete } from "./useDelete";
import { useXProfile } from "./useXProfile";
import { XPostPreview } from "./XPostPreview";
import { profileHref, XShell, XWaiting } from "./XShell";

type Kind = "post" | "thread" | "video";
const KINDS: { key: Kind; label: string }[] = [
  { key: "post", label: "Posts" },
  { key: "thread", label: "Threads" },
  { key: "video", label: "Videos" },
];
const KIND_KEYS = KINDS.map((k) => k.key);

const PAGE_SIZE = 6;

interface Run {
  generated: number;
  signalsUsed: number;
  /** What was read from X, in US dollars. */
  usd?: number;
  population: string;
}
/** `live`: trackers could have been read, so none is worth saying. */
const runWords = (r: Run, live: boolean): string =>
  `${r.generated} ideas${live || r.signalsUsed ? ` from ${r.signalsUsed} live signal${r.signalsUsed === 1 ? "" : "s"}` : ""}` +
  (r.usd ? ` · read from X for ${usdWords(r.usd)}` : "") +
  ` · scored against the ${r.population} stratum.`;

type View = "cards" | "board" | "table";
const VIEW_KEYS: readonly View[] = ["cards", "board", "table"];
const VIEWS: PageView<View>[] = [
  { value: "cards", label: "Cards", icon: LayoutGrid },
  { value: "board", label: "Board", icon: Columns3 },
  { value: "table", label: "Table", icon: Table2 },
];

const SORT: SortColumns<XIdea> = {
  idea: (i) => i.title,
  angle: (i) => i.angle,
  stage: (i) => ideaStage(i),
  created: (i) => i.createdAt,
};

/** How old an idea is. Past a day, the moment behind it may have gone. */
function Age({ idea }: { idea: XIdea }) {
  const stale = isStale(idea.createdAt, Date.now());
  return (
    <span title={stale ? "Over a day old, so the moment behind it may have passed." : "Under a day old"} className="text-[11px] text-ink2">
      <StatusMark tone={stale ? "mid" : "ok"}>{timeAgo(idea.createdAt)}</StatusMark>
    </span>
  );
}

export function IdeasPage({ handle }: { handle: string }) {
  const params = useSearchParams();
  const narrow = useNarrow();
  const x = useXData();
  const live = !!x?.on;
  const { profile, owner, property, loading } = useXProfile(handle);
  const [ideas, setIdeas] = useState<XIdea[]>([]);
  const [kind, setKind] = useChoice<Kind>("kind", KIND_KEYS, "post");
  const [view, setView] = useChoice<View>("view", VIEW_KEYS, "cards");
  // The board's and table's details. Undefined until something is picked, null once closed.
  const [pickedId, setPickedId] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [edited, setEdited] = useState<Record<string, string>>({});
  const [score, setScore] = useState<BothScores | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const j = await read<{ ideas?: XIdea[] }>(`/api/x/ideas?property=${encodeURIComponent(property)}`);
    if (j) setIdeas(j.ideas ?? []);
  }, [property]);

  useEffect(() => { void load(); }, [load]);

  const deletion = useDelete<XIdea>(async (i) => {
    const r = await send("PATCH", "/api/x/ideas", { id: i.id, status: "dismissed" });
    if (!r.ok) return r.reason;
    setIdeas((all) => all.filter((x) => x.id !== i.id));
    void load();
    return null;
  });

  // A template picked on the Templates page arrives as ?template=… — seed the board with it.
  // Not `params` itself: the kind and view are in the address too, and changing them isn't that.
  const template = params.get("template");
  useEffect(() => {
    if (!template || !property) return;
    void (async () => {
      const j = await fetch("/api/x/templates", { cache: "no-store" }).then((r) => r.json());
      const tpl = (j.templates ?? []).find((x: { id: string }) => x.id === template);
      if (tpl) {
        setOpenId("template");
        setEdited((e) => ({ ...e, template: tpl.skeleton }));
      }
    })();
  }, [template, property]);

  // A run's ideas are already saved, so there's nothing to put anywhere: only to show.
  const paid = usePaid(property, (job) => pageOf(job) === "ideas", (job: PaidView, r: Result) => {
    setNote(`${runWords(r as unknown as Run, live)} You asked for these ${timeAgo(new Date(job.startedAt).toISOString())}. Nothing more was paid for.`);
    void load();
    void take(property, job.id);
  });
  /** The same kind is already being made, so no other can start. */
  const making = paid.jobs.some((job) => job.state === "running" && job.place === `ideas ${kind}`);

  /** The price question, for exactly the request that was sent. A yes sends that one again, once. */
  const [asking, setAsking] = useState<{ body: { kinds: Kind[]; count: number }; place: string; price: string; approval: string; changed: string | null } | null>(null);

  async function generate(again?: { body: { kinds: Kind[]; count: number }; place: string; approval: string }) {
    if (busy || making) return;
    setBusy("generate"); setNote(null);
    const body = again?.body ?? { kinds: [kind], count: 6 };
    const at = again?.place ?? `ideas ${kind}`;
    const r = await send<WithPaid<Run>>("POST", "/api/x/ideas/generate", { property, ...body, ...(again ? { approval: again.approval } : {}) }, at);
    const ask = !r.ok && r.data && (r.data as { error?: unknown }).error === "approve" ? (r.data as unknown as { price?: unknown; approval?: unknown; message?: unknown }) : null;
    if (ask && typeof ask.approval === "string" && typeof ask.price === "string") {
      setAsking({ body, place: at, price: ask.price, approval: ask.approval, changed: again ? String(ask.message ?? "") : null });
    } else if (r.ok) {
      setNote([runWords(r.data, live), reused(r.data.paid) ?? ""].filter(Boolean).join(" "));
      if (r.data.paid) void take(property, r.data.paid.id);
      await load();
    } else if (r.status === 404) setNote("This profile isn't here any more, so nothing was made.");
    else setNote(`${r.reason}${r.status === 0 ? " If they were made, they'll be here when RanknestAI answers." : ""}`);
    setBusy(null);
    paid.check();
  }

  async function scoreText(text: string) {
    const j = await fetch("/api/x/score", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text,
        externalUrls: text.match(/https?:\/\/[^\s]+/g) ?? [],
        followers: owner?.followers ?? null,
      }),
    }).then((r) => r.json());
    if (!j.error) setScore(j);
  }

  async function toggleSave(i: XIdea) {
    const r = await send("PATCH", "/api/x/ideas", { id: i.id, saved: !i.saved });
    if (!r.ok) setNote(`“${i.title}” wasn't changed. ${r.reason}`);
    await load();
  }

  async function copyAndOpen(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch { /* clipboard denied — the composer still opens prefilled */ }
    window.open(`https://x.com/intent/tweet?text=${encodeURIComponent(text)}`, "_blank", "noreferrer");
  }

  const filtered = useMemo(
    () => ideas.filter((i) => (i.shape ?? "post") === kind),
    [ideas, kind],
  );
  const sort = useTableSort(filtered, SORT);
  const shown = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  if (!profile) return <XWaiting handle={handle} loading={loading} />;

  const textOf = (i: XIdea) => edited[i.id] ?? i.body ?? i.title;
  const edit = (i: XIdea, value: string) => setEdited((s) => ({ ...s, [i.id]: value }));
  const kindWord = KINDS.find((k) => k.key === kind)?.label.toLowerCase();
  const author = {
    name: owner?.displayName ?? profile.name,
    handle: profile.handle,
    avatarUrl: owner?.avatarUrl ?? null,
    verified: owner?.isVerified ?? false,
  };
  /** Opens an idea's preview and its (free) score, or closes it with null. */
  const open = (i: XIdea | null) => {
    setOpenId(i?.id ?? null);
    setScore(null);
    if (i) void scoreText(textOf(i));
  };

  const empty = filtered.length === 0;
  const details = !empty && view !== "cards";
  const selected = !details
    ? null
    : pickedId === undefined
      ? (narrow ? null : filtered[0])
      : (filtered.find((i) => i.id === pickedId) ?? null);

  const inspector = selected && (
    <>
      <InspectorHead kicker={`Idea for a ${kind}`} title={<><span className="text-ink3">#{selected.seq}</span> {selected.title}</>} onClose={() => setPickedId(null)} />
      <InspectorSection>
        {selected.angle && <p className="leading-[18px] text-ink2 [overflow-wrap:anywhere]">{selected.angle}</p>}
        <Facts
          rows={[
            ["Format", kind],
            ["Stage", ideaStage(selected)],
            ["Created", timeAgo(selected.createdAt)],
            ["Written from", selected.evidence?.[0]?.label ?? "Your index"],
          ]}
        />
      </InspectorSection>
      <InspectorSection>
        <Field label="Draft, edit it here">
          <textarea
            value={textOf(selected)}
            onChange={(e) => edit(selected, e.target.value)}
            rows={8}
            className={`${inputClass} text-[13px] leading-5`}
          />
        </Field>
      </InspectorSection>
      <InspectorSection title="Actions">
        <Link href={`${profileHref(handle, "compose")}?idea=${selected.id}`} className="rn-btn rn-btn-pri">
          <PenLine aria-hidden /> Open in composer
        </Link>
        <Button
          onClick={() => {
            setPage(Math.max(0, Math.floor(filtered.findIndex((i) => i.id === selected.id) / PAGE_SIZE)));
            open(selected);
            setView("cards");
          }}
        >
          Preview &amp; score
        </Button>
        <div className="grid grid-cols-2 gap-2">
          <Button aria-pressed={selected.saved} onClick={() => void toggleSave(selected)}>
            <Bookmark aria-hidden fill={selected.saved ? "currentColor" : "none"} /> {selected.saved ? "Unsave" : "Save"}
          </Button>
          <Button onClick={() => deletion.ask(selected)}>
            <Trash2 aria-hidden /> Dismiss
          </Button>
        </div>
        <RowActions item={() => ideaItem(selected, textOf(selected))} alwaysVisible className="-ml-1.5" />
      </InspectorSection>
    </>
  );

  const body = empty ? (
    <Empty
      title={`No ${kind} ideas yet`}
      action={
        <Button onClick={() => void generate()} disabled={!!busy || making}>
          <Sparkles aria-hidden /> Generate some
        </Button>
      }
    >
      {live
        ? "Ideas are written from your trackers and your indexed posts. Add a tracker first and they will be about what is actually happening."
        : "Ideas are written from your niche and the posts and sources in your index. Add some there first, and they'll sound more like you."}
    </Empty>
  ) : view === "board" ? (
    <Lanes>
      {IDEA_STAGES.map((stage) => {
        const rows = filtered.filter((i) => ideaStage(i) === stage);
        return (
          <Lane key={stage} title={stage} count={rows.length}>
            {rows.map((i) => (
              <button
                key={i.id}
                type="button"
                aria-pressed={selected?.id === i.id}
                onClick={() => setPickedId(i.id)}
                className={`flex cursor-pointer flex-col gap-1.5 rounded-lg border bg-panel px-3 py-2.5 text-left hover:bg-raise ${selected?.id === i.id ? "border-acc" : "border-line"} ${FOCUS}`}
              >
                <span className="font-medium [overflow-wrap:anywhere]">
                  <span className="text-ink3">#{i.seq}</span> {i.title}
                </span>
                {i.angle && <span className="text-[11px] leading-4 text-ink2 [overflow-wrap:anywhere]">{i.angle}</span>}
                <Age idea={i} />
              </button>
            ))}
          </Lane>
        );
      })}
    </Lanes>
  ) : view === "table" ? (
    <Card as="section" padded={false} aria-label="Ideas" className="overflow-hidden">
      <div className="overflow-x-auto">
        <table className="rn-tbl min-w-[620px]">
          <thead>
            <tr>
              <SortableTh sort={sort} col="idea">Idea</SortableTh>
              <SortableTh sort={sort} col="angle">Angle</SortableTh>
              <SortableTh sort={sort} col="stage">Stage</SortableTh>
              <SortableTh sort={sort} col="created">Created</SortableTh>
            </tr>
          </thead>
          <tbody>
            {sort.rows.map((i) => (
              <tr key={i.id} className={selected?.id === i.id ? "[&>td]:!bg-tint" : undefined}>
                <td className="w-[260px]">
                  <button type="button" aria-pressed={selected?.id === i.id} onClick={() => setPickedId(i.id)} className={`cursor-pointer rounded-sm text-left [overflow-wrap:anywhere] hover:text-acc-ink ${FOCUS}`}>
                    <span className="text-ink3">#{i.seq}</span> {i.title}
                  </button>
                </td>
                <td className="text-ink2 [overflow-wrap:anywhere]">{i.angle}</td>
                <td>{ideaStage(i)}</td>
                <td><Age idea={i} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  ) : (
    <>
      <div className={`grid grid-cols-[repeat(auto-fill,minmax(min(380px,100%),1fr))] gap-3 ${openId ? "items-start" : ""}`}>
        {shown.map((i) => {
          const text = textOf(i);
          const isOpen = openId === i.id;
          return (
            <Card key={i.id} as="section" aria-label={i.title} className="flex flex-col gap-2.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-[13px] leading-5 font-semibold [overflow-wrap:anywhere]">
                    <span className="text-ink3">#{i.seq}</span> {i.title}
                  </h3>
                  {i.angle && <p className="leading-[18px] text-ink2 [overflow-wrap:anywhere]">{i.angle}</p>}
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  {i.saved && <span className="rn-tag">saved</span>}
                  <IconButton label={i.saved ? "Unsave idea" : "Save idea"} aria-pressed={i.saved} onClick={() => void toggleSave(i)} className={i.saved ? "text-acc-ink" : ""}>
                    <Bookmark fill={i.saved ? "currentColor" : "none"} aria-hidden />
                  </IconButton>
                  <IconButton label="Dismiss idea" onClick={() => deletion.ask(i)}>
                    <Trash2 aria-hidden />
                  </IconButton>
                </div>
              </div>

              <textarea
                value={text}
                onChange={(e) => edit(i, e.target.value)}
                rows={isOpen ? 8 : 4}
                aria-label={`Draft for ${i.title}`}
                className={`${inputClass} field-sizing-content min-h-24 flex-auto text-[13px] leading-5`}
              />

              <div className="flex flex-wrap items-center gap-1.5">
                <Link href={`${profileHref(handle, "compose")}?idea=${i.id}`} className="rn-btn rn-btn-pri">
                  <PenLine aria-hidden /> Open in composer
                </Link>
                <Button onClick={() => void copyAndOpen(i.id, text)} title="Copies it, then opens X with it filled in">
                  {copiedId === i.id ? <Check aria-hidden /> : <ExternalLink aria-hidden />}
                  {copiedId === i.id ? "Copied" : "Copy"}
                </Button>
                <Button aria-expanded={isOpen} onClick={() => open(isOpen ? null : i)}>
                  {isOpen ? "Hide preview" : "Preview & score"}
                </Button>
                <span className="ml-auto flex items-center gap-1.5">
                  <RowActions item={() => ideaItem(i, text)} alwaysVisible />
                  <Age idea={i} />
                </span>
              </div>

              {isOpen && (
                <div className="flex flex-col gap-3 border-t border-line pt-3">
                  <XPostPreview
                    className="rounded-md bg-raise p-3.5"
                    author={author}
                    text={text}
                    draft
                    stats={{ replies: 12, reposts: 48, likes: 312, views: 18400 }}
                  />
                  <div className="flex flex-wrap items-center gap-2.5">
                    <Button onClick={() => void scoreText(text)}>Re-score edited text</Button>
                    <span className="text-[11px] text-ink2">Counts above are samples.</span>
                  </div>
                  {score && <ScorePanel reach={score.reach} saves={score.saves} />}
                </div>
              )}
            </Card>
          );
        })}
      </div>
      <Pagination page={page} pageSize={PAGE_SIZE} total={filtered.length} onPage={setPage} />
    </>
  );

  const flush = !empty && view === "board";
  return (
    <>
      <PageTools
        views={empty ? undefined : VIEWS}
        view={view}
        onView={(next) => {
          setView(next);
          setPickedId(undefined);
        }}
        ask={`Which of my X ideas for @${profile.handle} should I post first?`}
      />
      <XShell
        profile={profile}
        owner={owner}
        title="Ideas"
        subtitle={live ? "Written from what is happening in your niche right now, in your register." : "Written from your niche and your index, in your register."}
        actions={
          <Button variant="primary" onClick={() => void generate()} disabled={!!busy || making} aria-busy={busy === "generate" || making || undefined}>
            {busy === "generate" || making ? <Spinner /> : <Sparkles aria-hidden />}
            Generate {kindWord}
          </Button>
        }
        flush={flush}
        inspector={inspector}
        inspectorLabel="Idea details"
      >
        <div className={`flex flex-col gap-3 text-xs ${flush ? "!shrink-0 px-4 pb-3" : ""}`}>
          <PaidWork work={paid} jobs={busy === "generate" ? paid.jobs.filter((job) => job.state !== "running") : paid.jobs} />
          {note && <Notice>{note}</Notice>}
          {asking && (
            <ConfirmDialog
              title={`Generate ${asking.body.count} ${KINDS.find((k) => k.key === asking.body.kinds[0])?.label.toLowerCase() ?? "ideas"}?`}
              detail={[asking.changed, asking.price, "The ideas are saved in Ideas. Your yes is for this one run only."].filter(Boolean).join(" ")}
              confirmLabel="Generate"
              tone="primary"
              onCancel={() => setAsking(null)}
              onConfirm={() => {
                const { body, place, approval } = asking;
                setAsking(null);
                void generate({ body, place, approval });
              }}
            />
          )}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <Segmented
              label="Format"
              options={KINDS.map((k) => ({
                value: k.key,
                label: `${k.label} ${ideas.filter((i) => (i.shape ?? "post") === k.key).length}`,
              }))}
              value={kind}
              onChange={(next) => { setKind(next); setPage(0); setOpenId(null); setPickedId(undefined); }}
            />
            <p className="text-[11px] leading-4 text-ink2">
              {x?.on ? (
                <>
                  Each run reads up to {MAX_LIVE_TRACKERS} trackers through <SiteIcon site={x.site} size={14} className="mr-1" />
                  {x.label}, {POSTS_PER_TRACKER} posts each, for {upToUsd(MAX_LIVE_TRACKERS * Math.max(searchUsd(x, POSTS_PER_TRACKER), postsUsd(x, POSTS_PER_TRACKER)))}, and uses your AI model.
                </>
              ) : (
                "Each run uses your AI model."
              )}
            </p>
          </div>
        </div>
        {body}
      </XShell>

      {deletion.item && (
        <ConfirmDialog
          title="Dismiss this idea?"
          detail="It disappears from the board. Anything you already wrote from it is unaffected."
          confirmLabel="Dismiss"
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
