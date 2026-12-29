"use client";

import {
  Suspense,
  lazy,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  NodeResizeControl,
  ResizeControlVariant,
  useReactFlow,
  useStoreApi,
  type ControlPosition,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { Check, Clock, FoldVertical, Lock } from "lucide-react";
import { Markdown } from "@/components/ui/Markdown";
import { NOTE_COLORS, isNoteColor, noteTitle, type PlannerNoteData } from "@/lib/planner/types";
import { FENCE_RE, TASK_RE, noteLines as lines, toggleTaskLine } from "@/lib/planner/markdown";
import { usePlanner } from "./context";
import { SideHandles } from "./SideHandles";
import { togglesAsText } from "@/lib/pictures/editor/markdown";
import { cardText } from "./pictures";

/**
 * A rich-text note on the planner — a sticky-note card in one of the NOTE_COLORS.
 *
 * Most of the time the card is a cheap static preview of its markdown (the app's own Markdown
 * renderer), because one live BlockNote editor per note is what makes a month page with forty
 * notes crawl. Double-click, or Enter while it is the only thing selected, mounts NoteEditor in
 * place (lazily — BlockNote is not in the board's first chunk); Escape or focus moving elsewhere
 * on the board unmounts it again, and NoteEditor hands over its last keystrokes as it goes. The
 * board allows one editor at a time (PlannerActions.editingId).
 *
 * Checklists are live in the preview: ticking a box rewrites that one `- [ ]` line in the
 * markdown, so a to-do note is usable without opening it. The header's done box strikes the
 * note's title (its first line) and fades the rest.
 *
 * Width is the user's (data.w); height follows the text up to 520 px and then scrolls, until
 * the user drags the top or bottom edge — only then is data.h stored, and "Fit height" gives
 * the text back control. The side edges resize width alone for that reason: xyflow pins a node's
 * height attribute on any two-way resize, which would freeze an auto-height note.
 */

/* ------------------------------------------------------------------ markdown helpers (pure) */

// What a task line is, and ticking one, live in lib/planner/markdown: AI chat's planner tools
// tick the same boxes on the server.

export type NoteSegment =
  | { kind: "md"; text: string; title?: boolean }
  | { kind: "task"; line: number; depth: number; checked: boolean; text: string; title?: boolean };

/**
 * A note's markdown split into what the Markdown renderer draws and the checklist items drawn
 * here as real checkboxes. A task keeps its line number, so toggling it edits exactly that line.
 * With `splitTitle`, the first non-empty line (a toggle's title, if it starts with one) becomes its
 * own segment flagged `title` (the done state strikes it). Lines inside code fences are never tasks.
 */
export function noteSegments(markdown: string, { splitTitle = false } = {}): NoteSegment[] {
  const out: NoteSegment[] = [];
  let buf: string[] = [];
  let fence = false;
  let titleDone = !splitTitle;
  const push = () => {
    if (buf.some((l) => l.trim())) out.push({ kind: "md", text: buf.join("\n") });
    buf = [];
  };
  lines(markdown).forEach((line, i) => {
    if (FENCE_RE.test(line)) fence = !fence;
    const task = fence ? null : TASK_RE.exec(line);
    if (task) {
      push();
      const indent = task[1].replace(/\t/g, "  ").length;
      out.push({
        kind: "task",
        line: i,
        depth: Math.min(4, Math.floor(indent / 2)),
        checked: task[2] !== " ",
        text: task[3],
        ...(titleDone ? {} : { title: true }),
      });
      titleDone = true;
      return;
    }
    if (!titleDone && line.trim() && !fence && !/^\s*<\/?details>\s*$/.test(line)) {
      push();
      out.push({ kind: "md", text: line, title: true });
      titleDone = true;
      return;
    }
    buf.push(line);
  });
  push();
  return out;
}

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/**
 * BlockNote writes markdown through remark, which backslash-escapes punctuation ("5 \* 3",
 * "\#1") and encodes edge whitespace as character references ("&#x20;"). The preview renderer
 * does not unescape, so the card would show the backslashes; this restores the text first.
 */
export function readableMarkdown(markdown: string): string {
  return markdown
    .replace(/\\([!-/:-@[-`{-~])/g, "$1")
    .replace(/&#x([0-9a-f]{1,6});/gi, (m, hex: string) => safeChar(parseInt(hex, 16), m))
    .replace(/&#(\d{1,7});/g, (m, dec: string) => safeChar(parseInt(dec, 10), m))
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, name: string) => NAMED_ENTITIES[name]);
}

function safeChar(code: number, fallback: string): string {
  try {
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : fallback;
  } catch {
    return fallback;
  }
}

/** "09:15" → "9:15 AM" / "09:15", as the user's locale writes times. */
function formatTime(time: string | null | undefined): string {
  const m = /^(\d{2}):(\d{2})$/.exec(time ?? "");
  if (!m) return "";
  return new Date(2000, 0, 1, Number(m[1]), Number(m[2])).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
}

/* ------------------------------------------------------------------ styles */

/**
 * The note card's type scale and BlockNote's look inside a note. The Markdown renderer and
 * BlockNote are both styled for full pages (20 px headings, 16 px body, a 54 px gutter for the
 * block handles); in a 280 px card they are scaled down and take the note's own ink colour.
 * Unlayered, so these win over the Tailwind utilities the Markdown renderer ships with; scoped
 * to `.planner-note`, so AI Flow and the dock's quick note are untouched.
 */
const NOTE_CSS = `
.planner-note .planner-md>div{color:inherit;font-size:13.5px;line-height:1.5}
.planner-note .planner-md>div>*{margin-block:0}
.planner-note .planner-md>div>*+*{margin-top:.45em}
.planner-note .planner-md :is(h2,h3,h4,h5){color:inherit;line-height:1.3;font-weight:700}
.planner-note .planner-md :is(h2,h3,h4,h5){letter-spacing:normal;text-transform:none}
.planner-note .planner-md h2{font-size:1.24em;font-weight:800}
.planner-note .planner-md h3{font-size:1.12em}
.planner-note .planner-md h4{font-size:1.02em}
.planner-note .planner-md h5{font-size:.95em;opacity:.85}
.planner-note .planner-md :is(ul,ol){padding-left:1.2em}
.planner-note .planner-md li+li{margin-top:.15em}
.planner-note .planner-md li::marker{color:color-mix(in oklab,currentColor 55%,transparent)}
.planner-note .planner-md a{color:inherit;text-decoration-color:color-mix(in oklab,currentColor 45%,transparent)}
.planner-note .planner-md code{background:color-mix(in oklab,currentColor 10%,transparent);color:inherit;font-size:.9em}
.planner-note .planner-md blockquote{color:inherit;background:color-mix(in oklab,currentColor 6%,transparent)}
.planner-note .planner-md blockquote{border-color:color-mix(in oklab,currentColor 30%,transparent)}
.planner-note .planner-md img{display:block;width:100%;height:auto;max-height:240px;object-fit:cover}
.planner-note .planner-md img{border:0;border-radius:8px;margin:.25em 0}
.planner-note .planner-md pre{font-size:12px}
.planner-note .planner-md table{font-size:12.5px}
.planner-note .planner-md :is(th,td){color:inherit;padding:.25em .5em}
.planner-note .planner-task .planner-md>div{line-height:1.4}
.planner-note .bn-container,.planner-note .bn-editor{background:transparent}
.planner-note .bn-editor{color:inherit;padding-inline:2px}
.planner-note .bn-default-styles{font-size:14px}
.planner-note [data-content-type="heading"][data-level="1"]{--level:1.45em}
.planner-note [data-content-type="heading"][data-level="2"]{--level:1.25em}
.planner-note [data-content-type="heading"][data-level="3"]{--level:1.1em}
.planner-note .bn-side-menu{display:none}
.planner-note .bn-suggestion-menu{min-width:300px}
`;

/* ------------------------------------------------------------------ preview */

const NoteEditor = lazy(() => import("./NoteEditor"));
const loadEditor = () => void import("./NoteEditor").catch(() => undefined);

/**
 * Part of a note's text. Pictures on other sites are links, because the text may be AI chat's
 * (pictures.ts). `cardText` always comes last, so it checks whatever the others make. A toggle's title
 * is HTML, so it's read before anything else is decoded.
 */
export const NoteText = ({ text }: { text: string }) => <Markdown text={cardText(readableMarkdown(togglesAsText(text)))} images="local" compact />;

const NotePreview = memo(function NotePreview({
  markdown,
  done,
  selected,
  onToggle,
}: {
  markdown: string;
  done: boolean;
  selected: boolean;
  onToggle?: (line: number) => void;
}) {
  const segments = useMemo(() => noteSegments(markdown, { splitTitle: done }), [markdown, done]);

  if (!segments.length) {
    return (
      <p className="py-1 text-[13px] italic opacity-75">
        {selected ? "Empty note. Press Enter or double-click to write" : "Empty note. Double-click to write"}
      </p>
    );
  }

  return (
    <div className="space-y-1.5">
      {segments.map((seg, i) => {
        const struck = done && seg.title;
        const faded = done && !seg.title;
        if (seg.kind === "md") {
          return (
            <div
              key={i}
              className={`planner-md ${struck ? "line-through decoration-2 opacity-70" : ""} ${faded ? "opacity-60" : ""}`}
            >
              <NoteText text={seg.text} />
            </div>
          );
        }
        return (
          <div
            key={i}
            className={`planner-task flex items-start gap-2 ${faded ? "opacity-60" : ""}`}
            style={seg.depth ? { paddingLeft: seg.depth * 18 } : undefined}
          >
            <button
              type="button"
              role="checkbox"
              aria-checked={seg.checked}
              aria-label={seg.checked ? "Mark as not done" : "Mark as done"}
              disabled={!onToggle}
              onClick={() => onToggle?.(seg.line)}
              className={`nodrag mt-[3px] flex h-[15px] w-[15px] shrink-0 items-center justify-center rounded-[4px] border-[1.5px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc motion-reduce:transition-none ${
                seg.checked ? "border-acc bg-acc text-on-acc" : "border-current/60 enabled:hover:border-acc"
              }`}
            >
              {seg.checked && <Check className="h-2.5 w-2.5" strokeWidth={3.5} />}
            </button>
            <div
              className={`planner-md min-w-0 flex-1 ${
                seg.checked || struck ? "line-through decoration-current/60 opacity-60" : ""
              }`}
            >
              {seg.text.trim() ? <NoteText text={seg.text} /> : <div>&nbsp;</div>}
            </div>
          </div>
        );
      })}
    </div>
  );
});

/* ------------------------------------------------------------------ the node */

const LINE_CLASS = "!border-acc/50";
const HANDLE_CLASS = "!h-2.5 !w-2.5 !rounded-sm !border-2 !border-acc !bg-panel";
/** Paper on paper: a small shadow, so a note reads as lying on the page rather than printed on it. */
const NOTE_SHADOW = "shadow-[0_1px_2px_rgb(0_0_0/0.16),0_5px_14px_rgb(0_0_0/0.15)]";
const CORNERS: ControlPosition[] = ["top-left", "top-right", "bottom-left", "bottom-right"];

/**
 * BlockNote's dropdowns that may portal out of the card to <body>. Its menus (slash menu, toolbars,
 * link and colour pickers) normally render into the editor's own container, inside the card.
 */
const EDITOR_PORTALS = "[data-floating-ui-portal], .mantine-Popover-dropdown, .mantine-Menu-dropdown";

/**
 * Never this note's editor, even though it looks like one: another BlockNote editor (the dock's
 * quick note, an AI Flow document) or anything in a dock panel. Matching them by BlockNote's own
 * classes once kept a note "editing" while the user typed in the quick note — Delete and undo
 * stayed off for the board all that time.
 */
const ELSEWHERE = ".bn-root, .bn-container, [data-dock-panel]";

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable) return true;
  return !!el.closest?.("button, a, [role='dialog'], [role='menu'], [role='listbox']");
}

function NoteNodeImpl({ id, data, selected, dragging }: NodeProps<Node<PlannerNoteData, "note">>) {
  const planner = usePlanner();
  const plannerRef = useRef(planner);
  plannerRef.current = planner;
  const store = useStoreApi();
  const { updateNode } = useReactFlow();
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const escapedAt = useRef(0);
  const [overflowing, setOverflowing] = useState(false);
  const [hint, setHint] = useState<string | null>(null);

  const editing = planner.editingId === id;
  const locked = data.locked === true;
  const done = data.done === true;
  const markdown = typeof data.markdown === "string" ? data.markdown : "";
  const color = isNoteColor(data.color) ? data.color : "yellow";
  const palette = NOTE_COLORS[color];
  const w = typeof data.w === "number" && data.w > 0 ? data.w : 280;
  const h = typeof data.h === "number" && data.h > 0 ? data.h : undefined;
  const time = formatTime(data.time);
  const title = noteTitle(markdown);

  // Warm the editor chunk as soon as a note is selected, so the first double-click is instant.
  useEffect(() => {
    if (selected) loadEditor();
  }, [selected]);

  const focusNode = useCallback(() => {
    const wrapper = rootRef.current?.closest<HTMLElement>(".react-flow__node");
    wrapper?.focus({ preventScroll: true });
  }, []);

  const startEditing = useCallback(() => {
    if (locked) {
      setHint("Locked. Unlock to edit");
      return;
    }
    plannerRef.current.setEditing(id);
  }, [id, locked]);

  const stopEditing = useCallback(() => {
    if (plannerRef.current.editingId === id) plannerRef.current.setEditing(null);
  }, [id]);

  useEffect(() => {
    if (!hint) return;
    const t = setTimeout(() => setHint(null), 1800);
    return () => clearTimeout(t);
  }, [hint]);

  // Enter writes in the note when it is the only thing selected, like double-click.
  useEffect(() => {
    if (!selected || editing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat || e.defaultPrevented) return;
      if (isTyping(e.target)) return;
      if (store.getState().nodes.filter((n) => n.selected).length !== 1) return;
      e.preventDefault();
      startEditing();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, editing, store, startEditing]);

  // Past its height the preview scrolls; only then does the wheel belong to the note rather
  // than the board's zoom (a short note under the cursor must not swallow the wheel).
  useEffect(() => {
    const el = bodyRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => setOverflowing(el.scrollHeight > el.clientHeight + 1);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [markdown, editing, h, w, done]);

  /**
   * Leaving the note ends the edit. Focus moving to the note's own header, or into one of
   * BlockNote's menus, does not — but another editor on the page (the dock's quick note) is
   * somewhere else, however much it looks like this one. The check waits a beat because a menu
   * takes focus a tick after the editor gives it up, and it only ever ends THIS note's edit — if
   * another note became the editing one meanwhile, that is left alone.
   *
   * Escape arrives here too: BlockNote answers Escape by blurring the editor (and marks the key
   * handled, so NoteEditor's own onDone rarely runs). When that blur follows an Escape, focus
   * goes back to the note so the keyboard can carry on (Enter to edit again, Delete, arrows).
   */
  const onBlur = useCallback(
    (e: FocusEvent<HTMLDivElement>) => {
      if (plannerRef.current.editingId !== id) return;
      const inside = (el: Element | null) => {
        if (!el || el === document.body) return false;
        const wrapper = rootRef.current?.closest(".react-flow__node");
        if (wrapper?.contains(el)) return true;
        return !el.closest(ELSEWHERE) && !!el.closest(EDITOR_PORTALS);
      };
      if (inside(e.relatedTarget as Element | null)) return;
      window.setTimeout(() => {
        if (inside(document.activeElement) || plannerRef.current.editingId !== id) return;
        stopEditing();
        if (Date.now() - escapedAt.current < 600) focusNode();
      }, 120);
    },
    [id, stopEditing, focusNode],
  );

  const onDoubleClick = useCallback(
    (e: ReactMouseEvent) => {
      if (editing) return;
      if ((e.target as HTMLElement).closest("button, a, input")) return;
      e.stopPropagation();
      startEditing();
    },
    [editing, startEditing],
  );

  const toggleTask = useCallback(
    (line: number) => {
      const next = toggleTaskLine(markdown, line);
      if (next !== null) plannerRef.current.updateData(id, { markdown: next });
    },
    [id, markdown],
  );

  /** Give the height back to the text: drop data.h and the height xyflow pinned on the node. */
  const fitHeight = useCallback(() => {
    updateNode(id, (node) => ({ ...node, height: undefined, data: { ...node.data, h: undefined } }));
  }, [id, updateNode]);

  const style = {
    width: w,
    height: h,
    maxHeight: h ? undefined : 520,
    // Room to click into while writing — but never taller than a height the user set, which
    // xyflow has also pinned on the node's wrapper.
    minHeight: editing && !h ? 132 : undefined,
    "--note-bg": palette.light,
    "--note-bg-dark": palette.dark,
    "--note-ink": palette.ink,
  } as CSSProperties;

  const showControls = !!selected && !locked && !dragging;

  return (
    <div
      ref={rootRef}
      style={style}
      role="group"
      aria-label={title ? `Note: ${title}` : "Empty note"}
      onDoubleClick={onDoubleClick}
      onBlur={onBlur}
      onKeyDownCapture={(e) => {
        if (e.key === "Escape" && editing) escapedAt.current = Date.now();
      }}
      // Deliberately not `position: relative` — see DocNode: the handles below must not be clipped.
      className={`planner-note group flex flex-col overflow-hidden rounded-[13px] bg-[var(--note-bg)] text-[color:var(--note-ink)] transition-shadow motion-reduce:transition-none dark:bg-[var(--note-bg-dark)] dark:text-ink ${
        editing || selected ? "ring-2 ring-acc" : "ring-1 ring-current/15"
      } ${dragging ? "shadow-[var(--shadow)]" : NOTE_SHADOW}`}
    >
      <style href="planner-note-css" precedence="planner">
        {NOTE_CSS}
      </style>

      {showControls && (
        <>
          {(["left", "right"] as const).map((pos) => (
            <NodeResizeControl
              key={pos}
              position={pos}
              variant={ResizeControlVariant.Line}
              resizeDirection="horizontal"
              minWidth={180}
              maxWidth={1400}
              className={LINE_CLASS}
              onResize={(_, p) => planner.updateData(id, { w: Math.round(p.width) })}
            />
          ))}
          {(["top", "bottom"] as const).map((pos) => (
            <NodeResizeControl
              key={pos}
              position={pos}
              variant={ResizeControlVariant.Line}
              resizeDirection="vertical"
              minHeight={72}
              maxHeight={2400}
              className={LINE_CLASS}
              onResize={(_, p) => planner.resize(id, p.width, p.height)}
            />
          ))}
          {CORNERS.map((pos) => (
            <NodeResizeControl
              key={pos}
              position={pos}
              variant={ResizeControlVariant.Handle}
              minWidth={180}
              minHeight={72}
              maxWidth={1400}
              maxHeight={2400}
              className={HANDLE_CLASS}
              onResize={(_, p) => planner.resize(id, p.width, p.height)}
            />
          ))}
        </>
      )}

      <SideHandles />

      <div className="flex h-7 shrink-0 items-center gap-1.5 px-2.5 pt-1.5">
        <button
          type="button"
          role="checkbox"
          aria-checked={done}
          aria-label={done ? "Mark note as not done" : "Mark note as done"}
          title={done ? "Done. Click to reopen" : "Mark as done"}
          onClick={() => planner.updateData(id, { done: !done })}
          className={`nodrag flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] border-[1.5px] transition-opacity focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-acc motion-reduce:transition-none ${
            done
              ? "border-acc bg-acc text-on-acc"
              : `border-current/60 hover:border-acc ${selected || editing ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`
          }`}
        >
          {done && <Check className="h-3 w-3" strokeWidth={3.5} />}
        </button>
        {time && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-current/10 px-1.5 py-px text-[11px] font-semibold tabular-nums">
            <Clock className="h-3 w-3" aria-hidden /> {time}
          </span>
        )}
        {hint && (
          <span role="status" className="truncate text-[11px] font-semibold">
            {hint}
          </span>
        )}
        <span className="min-w-0 flex-1" />
        {h !== undefined && (selected || editing) && !locked && (
          <button
            type="button"
            onClick={fitHeight}
            title="Fit height to the text"
            aria-label="Fit note height to its text"
            className="nodrag shrink-0 rounded-[4px] p-0.5 hover:bg-current/10 focus-visible:outline-2 focus-visible:outline-acc"
          >
            <FoldVertical className="h-3.5 w-3.5" />
          </button>
        )}
        {locked && (
          <button
            type="button"
            onClick={() => planner.unlock(id)}
            title="Locked. Click to unlock"
            aria-label="Unlock note"
            className="nodrag shrink-0 rounded-[4px] p-0.5 hover:bg-current/10 focus-visible:outline-2 focus-visible:outline-acc"
          >
            <Lock className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div
        ref={bodyRef}
        className={`planner-note-body min-h-0 flex-1 overflow-y-auto px-3 pb-3 ${overflowing || editing ? "nowheel" : ""}`}
      >
        {editing ? (
          <Suspense fallback={<NotePreview markdown={markdown} done={done} selected />}>
            <NoteEditor
              markdown={markdown}
              onChange={(next) => plannerRef.current.updateData(id, { markdown: next })}
              onDone={() => {
                stopEditing();
                focusNode();
              }}
              placeholder="Write a note… type / for lists, checklists, headings"
            />
          </Suspense>
        ) : (
          <NotePreview markdown={markdown} done={done} selected={!!selected} onToggle={toggleTask} />
        )}
      </div>
    </div>
  );
}

export const NoteNode = memo(NoteNodeImpl);

export default NoteNode;
