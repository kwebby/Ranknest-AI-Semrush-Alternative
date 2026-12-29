"use client";

import { memo, type CSSProperties, type ReactNode } from "react";
import { NodeResizer } from "@xyflow/react";
import {
  Download,
  FileText,
  Gauge,
  Image as ImageIcon,
  Link2,
  ListTree,
  Loader2,
  Maximize2,
  Search,
  Share2,
  StickyNote,
  Trash2,
  Wand2,
} from "lucide-react";
import { StatusMark } from "@/components/v2/StatusMark";
import { CardHandle } from "./CardHandle";
import { FlowEditor } from "./FlowEditor";
import { CopyPostButton, CreateImageButton, PostImageBlock } from "./PostImage";
import { PLATFORM_COLOR, PlatformLogo, detectPlatform } from "./social";
import { useFlow } from "./context";
import { many, scoreTone } from "./words";
import type { FlowNodeProps, NodeKind, NodeStatus } from "./types";

/**
 * The AI nodes on the canvas: document, social post, research digest, outline
 * and note.
 *
 * Document and social share one component — a social node is just a narrower
 * document with a platform accent and no repurpose buttons of its own.
 *
 * A double-click on any of them, or Enter when it's selected, shows what's inside (opening.ts, FlowApp).
 */

const KIND_ICON: Partial<Record<NodeKind, ReactNode>> = {
  research: <Search aria-hidden className="h-4 w-4" />,
  content: <FileText aria-hidden className="h-4 w-4" />,
  social: <Share2 aria-hidden className="h-4 w-4" />,
  outline: <ListTree aria-hidden className="h-4 w-4" />,
  image: <ImageIcon aria-hidden className="h-4 w-4" />,
  note: <StickyNote aria-hidden className="h-4 w-4" />,
};

function NodeShell({
  selected,
  accent,
  name,
  children,
  w = 320,
  h,
  minW = 240,
  onResize,
}: {
  selected?: boolean;
  accent: string;
  /** What the card is called, for its connection points. */
  name: string;
  children: ReactNode;
  w?: number;
  h?: number;
  minW?: number;
  onResize?: (w: number, h: number) => void;
}) {
  const fixedHeight = h != null;
  return (
    <div
      style={{ width: w, height: h, borderTopColor: accent } as CSSProperties}
      className={`flow-card rounded-lg border border-t-[3px] bg-panel text-ink ${fixedHeight ? "flex flex-col" : ""} ${
        selected ? "border-acc ring-2 ring-acc/40" : "border-line2 hover:border-ink3"
      }`}
    >
      {onResize && (
        <NodeResizer
          minWidth={minW}
          minHeight={120}
          isVisible={!!selected}
          onResize={(_, params) => onResize(params.width, params.height)}
          lineClassName="!border-acc/50"
          handleClassName="!h-2.5 !w-2.5 !rounded-sm !border-2 !border-bg !bg-acc"
        />
      )}
      <CardHandle side="in" name={name} />
      <div className={fixedHeight ? "flex min-h-0 flex-1 flex-col overflow-hidden" : ""}>{children}</div>
      <CardHandle side="out" name={name} />
    </div>
  );
}

/** "Researching…" in a card's header while it's being made. */
function Working({ phase }: { phase?: string }) {
  return (
    <span role="status" className="ml-auto flex min-w-0 items-center gap-1.5 text-[11px] text-ink2">
      <Loader2 aria-hidden className="h-3 w-3 shrink-0 animate-spin motion-reduce:animate-none" />
      <span className="truncate">{phase || "working…"}</span>
    </span>
  );
}

const Running = () => (
  <div aria-hidden className="flow-run">
    <i />
  </div>
);

function NodeHeader({
  kind,
  title,
  status,
  phase,
}: {
  kind: NodeKind;
  title: string;
  status?: NodeStatus;
  phase?: string;
}) {
  return (
    <>
      <div className="flex min-h-10 items-center gap-2 px-3">
        <span className="shrink-0 text-acc-ink">{KIND_ICON[kind]}</span>
        <span className="min-w-0 truncate text-[13px] font-semibold">{title}</span>
        {status === "running" && <Working phase={phase} />}
        {status === "error" && (
          <StatusMark tone="bad" className="ml-auto shrink-0 text-[11px]">
            error
          </StatusMark>
        )}
      </div>
      {status === "running" && <Running />}
    </>
  );
}

const PILL_CLASS =
  "nodrag inline-flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-md border border-line2 px-2 text-[11px] font-medium text-ink2 hover:border-acc hover:text-ink disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:size-[13px] [&_svg]:shrink-0";

function PillButton({ onClick, children, title }: { onClick: () => void; children: ReactNode; title?: string }) {
  return (
    <button type="button" title={title} onClick={onClick} className={PILL_CLASS}>
      {children}
    </button>
  );
}

function DeleteButton({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <button
      type="button"
      title="Delete node"
      aria-label={`Delete ${name}`}
      onClick={onClick}
      className="nodrag ml-auto inline-flex size-[26px] shrink-0 items-center justify-center rounded-md text-ink2 hover:bg-raise hover:text-bad"
    >
      <Trash2 aria-hidden className="size-[13px]" />
    </button>
  );
}

function ScoreRing({ v }: { v: number }) {
  return (
    <span role="img" aria-label={`Overall score ${v}`} title={`Overall score ${v}`} className="relative inline-flex size-[34px] shrink-0 items-center justify-center">
      <svg aria-hidden viewBox="0 0 36 36" className="absolute inset-0 -rotate-90">
        <circle cx="18" cy="18" r="15" fill="none" stroke="var(--line)" strokeWidth="3" />
        <circle
          cx="18"
          cy="18"
          r="15"
          fill="none"
          stroke={scoreTone(v)}
          strokeWidth="3"
          strokeDasharray={`${(v / 100) * 94.2} 94.2`}
          strokeLinecap="round"
        />
      </svg>
      <span className="text-[11px] font-semibold tabular-nums">{v}</span>
    </span>
  );
}

/** Strip markdown to a one-paragraph teaser for the "editing elsewhere" state. */
const plainPreview = (markdown: string) =>
  markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`~|-]/g, " ")
    .replace(/\s+/g, " ")
    .trim() || "—";

function DocumentNode({ id, data, selected }: FlowNodeProps) {
  const flow = useFlow();
  const isSocial = data.kind === "social";
  const editingElsewhere = flow.editingId === id;
  const platform = detectPlatform(data);
  const accent = platform ? PLATFORM_COLOR[platform] : "var(--s1)";
  const name = data.title?.trim() || (isSocial ? "Social post" : "Untitled document");

  return (
    <NodeShell
      selected={selected}
      accent={accent}
      name={name}
      w={data.w ?? (isSocial ? 320 : 380)}
      h={data.h}
      minW={isSocial ? 260 : 300}
      onResize={(w, h) => flow.resize(id, w, h)}
    >
      <div className="flex shrink-0 items-center gap-1.5 py-1.5 pr-2 pl-3">
        {platform ? (
          <PlatformLogo platform={platform} size={18} />
        ) : (
          <span className="shrink-0 text-acc-ink">{KIND_ICON[data.kind]}</span>
        )}
        <input
          value={data.title ?? ""}
          onChange={(e) => flow.updateNodeTitle(id, e.target.value)}
          placeholder={isSocial ? "Social post" : "Untitled document"}
          aria-label="Title"
          className="nodrag h-7 min-w-0 flex-1 truncate rounded-[5px] bg-transparent px-1.5 text-[13px] font-semibold text-ink placeholder:text-ink3 hover:bg-raise focus:bg-raise"
        />
        {data.status === "running" && <Working phase={data.phase} />}
        {data.status === "error" && (
          <StatusMark tone="bad" className="shrink-0 text-[11px]">
            error
          </StatusMark>
        )}
        <button
          type="button"
          onClick={() => flow.expand(id)}
          title="Edit full screen"
          aria-label={`Edit ${name} full screen`}
          className="nodrag inline-flex size-7 shrink-0 items-center justify-center rounded-md text-ink2 hover:bg-raise hover:text-ink"
        >
          <Maximize2 aria-hidden className="h-3.5 w-3.5" />
        </button>
      </div>

      {data.status === "error" && (
        <p role="alert" className="px-3 pb-3 text-xs leading-[18px]">
          {data.error}
        </p>
      )}

      {data.status === "running" && (
        <>
          <Running />
          <div className="px-3 pt-2.5 pb-3.5 text-xs text-ink2">Generating — research → write → internal links…</div>
        </>
      )}

      {data.status !== "running" && data.markdown !== undefined && (
        <div className="flex min-h-0 flex-1 flex-col gap-2 px-2.5 pb-2.5">
          {data.formatName && (
            <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span className="rn-tag">{data.formatName}</span>
              {data.links && data.links.length > 0 && (
                <span className="inline-flex items-center gap-1 text-[11px] text-ink3">
                  <Link2 aria-hidden className="h-3 w-3" /> {data.links.length} links
                </span>
              )}
            </div>
          )}

          <div className={data.h ? "min-h-0 flex-1" : ""}>
            {editingElsewhere ? (
              <div className="relative h-full max-h-[440px] overflow-hidden rounded-md border border-line bg-sunk p-3 pb-9">
                <p className="line-clamp-[14] text-[12.5px] leading-[19px] text-ink2">
                  {plainPreview((data.markdown ?? "") || "")}
                </p>
                <div className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-1.5 border-t border-line bg-panel py-1.5 text-[11px] font-medium text-acc-ink">
                  <Maximize2 aria-hidden className="h-3 w-3" /> Editing in full screen…
                </div>
              </div>
            ) : (
              <FlowEditor
                key={`${id}-${data.jobId ?? "v0"}-${data.rev ?? 0}`}
                initialMarkdown={data.markdown ?? ""}
                onChange={(markdown) => flow.updateNodeMarkdown(id, markdown)}
                property={flow.property}
                digest={data.digest}
                fill={!!data.h}
              />
            )}
          </div>

          {isSocial && platform && <PostImageBlock id={id} data={data} />}

          <div className="flex shrink-0 flex-wrap items-center gap-[5px]">
            {data.score ? (
              <ScoreRing v={data.score.overall} />
            ) : (
              <PillButton title="Score this draft" onClick={() => flow.score(id)}>
                <Gauge aria-hidden /> Score
              </PillButton>
            )}

            <PillButton title="Regenerate" onClick={() => flow.regenerate(id)}>
              <Wand2 aria-hidden /> Redo
            </PillButton>

            {!isSocial && (
              <>
                <button
                  type="button"
                  title="Repurpose to X, X thread, Instagram carousel + reel, YouTube Shorts, LinkedIn, Pinterest, Bluesky & Threads"
                  onClick={() => flow.repurposeAll(id)}
                  className={`${PILL_CLASS} !border-acc bg-tint !text-acc-ink`}
                >
                  <Share2 aria-hidden /> All socials
                </button>
                <PillButton title="Repurpose to LinkedIn" onClick={() => flow.repurpose(id, "social_linkedin")}>
                  LinkedIn
                </PillButton>
                <PillButton title="Repurpose to X" onClick={() => flow.repurpose(id, "social_x")}>
                  X
                </PillButton>
                {/* postsFrom reads the canvas; "All socials" stamps data.postsAt when it ends, which re-renders this node. */}
                {(flow.postsFrom?.(id) ?? 0) > 0 && (
                  <PillButton title="Create an image for each social post made from this document, at each platform's size (asks first, with the price)" onClick={() => flow.createImagesFor?.(id)}>
                    <ImageIcon aria-hidden /> Images for posts
                  </PillButton>
                )}
              </>
            )}

            {isSocial && platform && (
              <>
                <CreateImageButton id={id} data={data} className={PILL_CLASS} />
                <CopyPostButton data={data} className={PILL_CLASS} />
              </>
            )}

            <PillButton title="Export Markdown" onClick={() => flow.exportNode(id, "md")}>
              <Download aria-hidden /> md
            </PillButton>
            <PillButton title="Export PDF" onClick={() => flow.exportNode(id, "pdf")}>
              pdf
            </PillButton>
            <PillButton title="Export HTML" onClick={() => flow.exportNode(id, "html")}>
              html
            </PillButton>
            <PillButton title="Export Word" onClick={() => flow.exportNode(id, "docx")}>
              doc
            </PillButton>

            <DeleteButton name={name} onClick={() => flow.remove(id)} />
          </div>

          {data.score && data.score.notes.length > 0 && (
            <ul className="shrink-0 space-y-0.5 text-[11px] leading-4 text-ink2">
              {data.score.notes.slice(0, 3).map((note, i) => (
                <li key={i}>· {note}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </NodeShell>
  );
}

/** Below a small card's header. It scrolls when the card has been made shorter than what it holds. */
const smallBody = (fixedHeight: boolean) => `px-3 pb-2.5 text-xs ${fixedHeight ? "nowheel min-h-0 flex-1 overflow-y-auto" : ""}`;

function ResearchNode({ id, data, selected }: FlowNodeProps) {
  const flow = useFlow();
  const digest = data.digest;
  const name = data.title || data.topic || "Research";

  return (
    <NodeShell
      selected={selected}
      accent="var(--s3)"
      name={name}
      w={data.w ?? 300}
      h={data.h}
      onResize={(w, h) => flow.resize(id, w, h)}
    >
      <NodeHeader kind="research" title={name} status={data.status} phase={data.phase} />
      <div className={`${smallBody(data.h != null)} ${data.status === "running" ? "pt-2.5" : ""}`}>
        {data.status === "error" && (
          <p role="alert" className="leading-[18px]">
            {data.error}
          </p>
        )}

        {digest ? (
          <div className="space-y-[7px] leading-[17px]">
            <div className="flex flex-wrap gap-[5px]">
              <span className="rn-tag">{many(digest.sources.length, "source")}</span>
              <span className="rn-tag">{many(digest.aiTakes.length, "AI engine")}</span>
              <span className="rn-tag">{many(digest.entities.length, "entity", "entities")}</span>
            </div>
            {digest.commonHeadings.length > 0 && (
              <p className="text-ink2">
                <span className="text-ink3">Subtopics:</span> {digest.commonHeadings.slice(0, 6).join(" · ")}
              </p>
            )}
            {digest.gaps.length > 0 && (
              <p className="text-ink2">
                <span className="text-ink3">Gaps:</span> {digest.gaps.slice(0, 3).join("; ")}
              </p>
            )}
            <p className="text-[11px] text-ink3">Connect → a content node to write from this digest.</p>
          </div>
        ) : data.status !== "running" ? (
          <p className="text-ink2">Empty research node.</p>
        ) : null}

        <div className="mt-2 flex items-center gap-[5px]">
          <PillButton title="Re-run research" onClick={() => flow.regenerate(id)}>
            <Wand2 aria-hidden /> Redo
          </PillButton>
          <DeleteButton name={name} onClick={() => flow.remove(id)} />
        </div>
      </div>
    </NodeShell>
  );
}

function OutlineNode({ id, data, selected }: FlowNodeProps) {
  const flow = useFlow();
  const sections = data.sections ?? [];
  const name = data.title || data.topic || "Outline";

  return (
    <NodeShell
      selected={selected}
      accent="var(--s4)"
      name={name}
      w={data.w ?? 300}
      h={data.h}
      onResize={(w, h) => flow.resize(id, w, h)}
    >
      <NodeHeader kind="outline" title={name} status={data.status} phase={data.phase} />
      <div className={`${smallBody(data.h != null)} ${data.status === "running" ? "pt-2.5" : ""}`}>
        {sections.length > 0 && (
          <ol className="mb-2 space-y-[3px] leading-[17px] text-ink2">
            {sections.map((section, i) => (
              <li key={i} className="flex gap-[7px]">
                <span className="shrink-0 tabular-nums text-ink3">{i + 1}.</span>
                <span className="min-w-0">{section.heading}</span>
              </li>
            ))}
          </ol>
        )}
        <div className="flex items-center gap-[5px]">
          <PillButton title="Generate a content node per section" onClick={() => flow.fanOut(id)}>
            <Wand2 aria-hidden /> Write all sections
          </PillButton>
          <DeleteButton name={name} onClick={() => flow.remove(id)} />
        </div>
      </div>
    </NodeShell>
  );
}

function NoteNode({ id, data, selected }: FlowNodeProps) {
  const flow = useFlow();
  const name = data.title || "Note";
  return (
    <NodeShell
      selected={selected}
      accent="var(--ref)"
      name={name}
      w={data.w ?? 240}
      h={data.h}
      minW={200}
      onResize={(w, h) => flow.resize(id, w, h)}
    >
      <NodeHeader kind="note" title={name} />
      <div className={`${smallBody(data.h != null)} leading-[18px] text-ink2`}>
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{data.text || "—"}</p>
        <div className="mt-2 flex">
          <DeleteButton name={name} onClick={() => flow.remove(id)} />
        </div>
      </div>
    </NodeShell>
  );
}

export const CONTENT_NODE_TYPES = {
  content: memo(DocumentNode),
  social: memo(DocumentNode),
  research: memo(ResearchNode),
  outline: memo(OutlineNode),
  note: memo(NoteNode),
};
