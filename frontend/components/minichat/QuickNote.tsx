"use client";

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, StickyNote, X } from "lucide-react";
import { useTheme } from "@/components/providers/ThemeProvider";
import { StatusMark } from "@/components/v2/StatusMark";
import {
  NOTE_COLORS,
  addDays,
  dayKey,
  isDayKey,
  noteTitle,
  parseDay,
  plannerHref,
  today,
  weekStart,
  type NoteColor,
  type PlannerItemRecord,
  type QuickNoteBody,
  type QuickNoteResponse,
} from "@/lib/planner/types";
import {
  HEADER_BUTTON,
  PANEL_MOTION,
  PANEL_POS,
  PANEL_SURFACE,
  PLANNER_ITEM_ADDED,
  keepKeysInPanel,
  panelLayer,
  panelShown,
  shortcut,
} from "./frame";
import { appendBlock, noteHasContent, takeSeeds, type DockSeed } from "./logic";
import { NoteBody, type NoteBodyHandle } from "./NoteBody";

/**
 * The dock's "+": a dated note written from any page, filed on that day's planner page.
 *
 * The note is a real planner item (POST /api/planner/note places it in the day page's notes
 * area), so it is on the board the next time the user opens that day — and a board that is
 * open right now adds it live from the `planner:item-added` event. "Open in Notes" goes to the
 * day with the note selected.
 *
 * The body is NoteBody (BlockNote, markdown in/out, like the planner's notes), so a quick note reads
 * exactly like one written on the board. It never loads anything from another site.
 *
 * NoteBody reports its text 400ms after the last change. ⌘↵ can come sooner than that, so a
 * save first waits for the editor to settle — otherwise the last words typed would be missing
 * from the saved note. ✕ waits the same way before deciding whether there is text to lose.
 *
 * Minimising (the dock button, or opening the chat) keeps the draft. Escape or ✕ closes: with
 * unsaved text that asks first, because it throws the text away.
 *
 * "Add to notes" on a table row (components/actions/rowActions.ts) arrives through the dock as
 * a seed: an empty note becomes the row, a draft gets it after a blank line — never replaced —
 * and a note already saved makes way for a new one. The date stays whatever the user picked.
 * NoteBody reads its markdown only when it mounts, so a seed takes the editor's latest text
 * (flushed first, so nothing typed in the last 400ms is lost) and remounts it with both.
 */

type Phase = "editing" | "saving" | "saved";

/** "Thu 24 Sep" in the user's own locale order. */
const shortDay = (key: string): string =>
  parseDay(key)?.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) ?? key;

/** What each POST /api/planner/note refusal means to the user. */
const SAVE_ERRORS: Record<string, string> = {
  bad_day: "That date isn't valid — pick another.",
  bad_time: "That time isn't valid — use hours and minutes, like 09:30.",
  empty_note: "The note is empty — write something first.",
  too_large: "This note is too long to save (the limit is 100 KB of text).",
  no_db: "The local database isn't running, so the note couldn't be saved.",
  db_error: "The database couldn't store the note.",
};

/** How long after the last keystroke NoteBody has certainly reported its text (its debounce is 400ms). */
const EDITOR_SETTLE_MS = 480;

/** Tab stays on the question's two buttons: what's behind it is covered. */
function keepFocusInside(e: ReactKeyboardEvent<HTMLElement>) {
  if (e.key !== "Tab") return;
  const buttons = [...e.currentTarget.querySelectorAll("button")];
  e.preventDefault();
  buttons[(buttons.indexOf(document.activeElement as HTMLButtonElement) + (e.shiftKey ? buttons.length - 1 : 1)) % buttons.length]?.focus();
}

export function QuickNote({
  open,
  overModal = false,
  seeds,
  onSeedsTaken,
  onClosed,
  onDraftChange,
}: {
  /** Visible. A minimised note stays mounted so its draft survives. */
  open: boolean;
  /** Drawn above the app's modals (frame.ts panelLayer). */
  overModal?: boolean;
  /** Rows sent with "Add to notes", in order; the ones not taken yet go into the note. */
  seeds?: readonly DockSeed[];
  /** Everything up to this nonce is in the note — the dock can let go of it. */
  onSeedsTaken?: (nonce: number) => void;
  /** The note is finished with (saved and dismissed, or discarded) — the dock drops it. */
  onClosed: () => void;
  /** Whether there is unsaved text, for the dock button's dot. */
  onDraftChange?: (hasDraft: boolean) => void;
}) {
  const router = useRouter();
  const { theme } = useTheme();
  const dark = theme === "dark";

  // Rows sent before the note had loaded are its opening text: the editor mounts once, with them.
  const [opening] = useState(() => takeSeeds(seeds, 0));
  const takenSeed = useRef(opening?.nonce ?? 0);

  const [day, setDay] = useState(() => dayKey(today()));
  const [time, setTime] = useState("");
  const [color, setColor] = useState<NoteColor>("yellow");
  const [markdown, setMarkdown] = useState(opening?.text ?? "");
  const [editorKey, setEditorKey] = useState(0);
  const [phase, setPhase] = useState<Phase>("editing");
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  /** Typed into since the last reset — the editor reports its text a moment later. */
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState<{ item: PlannerItemRecord; day: string; time: string | null; title: string } | null>(
    null,
  );

  const rootRef = useRef<HTMLElement>(null);
  const body = useRef<NoteBodyHandle>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const openNotesRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const markdownRef = useRef(opening?.text ?? "");
  const lastInputAt = useRef(0);
  const settleWaiter = useRef<(() => void) | null>(null);
  /** Until when the note follows its end as it grows — the moment after a row is added to it. */
  const revealUntil = useRef(0);

  const draft = phase !== "saved" && noteHasContent(markdown);

  const markInput = () => {
    lastInputAt.current = Date.now();
    if (!touched) setTouched(true);
  };

  useEffect(() => {
    onDraftChange?.(draft);
  }, [draft, onDraftChange]);

  // Minimised after saving: nothing left to keep, so the next "+" starts a fresh note — unless a
  // row is waiting to go in (sent while the save ran), which starts that fresh note below.
  useEffect(() => {
    if (!open && phase === "saved" && !takeSeeds(seeds, takenSeed.current)) onClosed();
  }, [open, phase, onClosed, seeds]);

  // A row sent with "Add to notes". Never mid-save — the text being saved is settled — so it waits
  // and then joins what is left: a new note once the save lands, the draft if it failed.
  useEffect(() => {
    if (phase !== "saving") {
      const fresh = takeSeeds(seeds, takenSeed.current);
      if (fresh) {
        takenSeed.current = fresh.nonce;
        const startOver = phase === "saved";
        // The editor reports its text 400ms after the last keystroke: take what it holds right now.
        if (!startOver) body.current?.flush();
        const current = startOver ? "" : markdownRef.current;
        const next = appendBlock(current, fresh.text, noteHasContent);
        // Added under a draft: follow the note's end while the editor refills, so the row shows.
        if (noteHasContent(current)) revealUntil.current = Date.now() + 1500;
        markdownRef.current = next;
        setMarkdown(next);
        setError(null);
        setConfirming(false);
        if (startOver) {
          // As "Add another": same day and colour, no time.
          lastInputAt.current = 0;
          setTouched(false);
          setTime("");
          setSaved(null);
          setPhase("editing");
        }
        setEditorKey((k) => k + 1);
      }
    }
    if (takenSeed.current && seeds?.some((s) => s.nonce <= takenSeed.current)) onSeedsTaken?.(takenSeed.current);
  }, [seeds, phase, onSeedsTaken]);

  useEffect(() => {
    const box = scrollRef.current;
    const card = box?.querySelector(".minichat-note");
    if (!box || !card || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (Date.now() < revealUntil.current) box.scrollTop = box.scrollHeight;
    });
    observer.observe(card);
    return () => observer.disconnect();
  }, [phase]);

  // Coming back to a minimised draft: put the caret back in the editor.
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current && phase === "editing") {
      requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>("[contenteditable='true']")?.focus());
    }
    wasOpen.current = open;
  }, [open, phase]);

  useEffect(() => {
    if (phase === "saved") requestAnimationFrame(() => openNotesRef.current?.focus());
  }, [phase]);

  // The question takes the focus. Keeping the note gives it back to the text.
  const asked = useRef(false);
  useEffect(() => {
    if (!confirming && !asked.current) return;
    asked.current = confirming;
    requestAnimationFrame(() => (confirming ? keepRef.current : rootRef.current?.querySelector<HTMLElement>("[contenteditable='true']"))?.focus());
  }, [confirming]);

  const onEditorChange = (next: string) => {
    markdownRef.current = next;
    setMarkdown(next);
    if (error) setError(null);
    settleWaiter.current?.();
  };

  /** Resolve once NoteBody has reported the latest keystrokes (or certainly would have). */
  const settle = () =>
    new Promise<void>((resolve) => {
      const wait = lastInputAt.current + EDITOR_SETTLE_MS - Date.now();
      if (wait <= 0) return resolve();
      const done = () => {
        clearTimeout(timer);
        settleWaiter.current = null;
        resolve();
      };
      const timer = setTimeout(done, wait);
      settleWaiter.current = () => {
        // A report that lands while typing is still settling is the flush of the final text.
        if (Date.now() - lastInputAt.current >= 380) done();
      };
    });

  const save = async () => {
    if (phase !== "editing") return;
    setPhase("saving");
    setError(null);
    await settle();
    const text = markdownRef.current.trim();
    if (!noteHasContent(text)) {
      setPhase("editing");
      setError(SAVE_ERRORS.empty_note);
      return;
    }
    if (!isDayKey(day)) {
      setPhase("editing");
      setError("Pick a date for the note.");
      return;
    }
    const body: QuickNoteBody = { day, time: time || null, markdown: text, color };
    try {
      const res = await fetch("/api/planner/note", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = (await res.json().catch(() => null)) as (Partial<QuickNoteResponse> & { error?: string }) | null;
      if (!res.ok || !json?.item) {
        setPhase("editing");
        setError(SAVE_ERRORS[json?.error ?? ""] ?? `The note couldn't be saved (error ${res.status}).`);
        return;
      }
      const item = json.item;
      window.dispatchEvent(new CustomEvent<PlannerItemRecord>(PLANNER_ITEM_ADDED, { detail: item }));
      setSaved({ item, day, time: time || null, title: noteTitle(text) });
      setPhase("saved");
    } catch {
      setPhase("editing");
      setError("Couldn't reach RanknestAI's local server. Your note is still here.");
    }
  };

  /**
   * Close, asking first when there is text to lose. `flushed`: NoteBody has just reported the
   * editor's text (its Escape does that before calling onDone). Otherwise — the header ✕ — the
   * last keystrokes may not have been reported yet, and judging the draft by the older copy
   * would drop a note typed in one go without asking.
   */
  const requestClose = async (flushed = false) => {
    if (phaseRef.current === "saving") return;
    if (phaseRef.current === "saved") return onClosed();
    if (!flushed) await settle();
    if (phaseRef.current !== "editing") return;
    if (noteHasContent(markdownRef.current)) setConfirming(true);
    else onClosed();
  };

  const openInNotes = () => {
    if (!saved) return;
    router.push(plannerHref("day", saved.day, saved.item.id));
    onClosed();
  };

  const addAnother = () => {
    // Same day and colour — notes tend to come in batches for one day; a time is per note.
    markdownRef.current = "";
    lastInputAt.current = 0;
    setMarkdown("");
    setTouched(false);
    setTime("");
    setSaved(null);
    setError(null);
    setEditorKey((k) => k + 1);
    setPhase("editing");
  };

  const onKeyDownCapture = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      if (!confirming) void save();
    }
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    keepKeysInPanel(e);
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (confirming) setConfirming(false);
    else void requestClose();
  };

  const todayKey = dayKey(today());
  const chips = [
    { label: "Today", day: todayKey },
    { label: "Tomorrow", day: dayKey(addDays(today(), 1)) },
    { label: "Next Monday", day: dayKey(addDays(weekStart(today()), 7)) },
  ];
  const swatch = NOTE_COLORS[color];
  const busy = phase === "saving";

  return (
    <section
      ref={rootRef}
      data-dock-panel
      role="dialog"
      aria-label="Quick note"
      aria-hidden={!open}
      inert={!open}
      onKeyDownCapture={onKeyDownCapture}
      onKeyDown={onKeyDown}
      className={`${PANEL_POS} ${panelLayer(overModal)} ${PANEL_SURFACE} ${PANEL_MOTION} ${panelShown(open)} w-[380px]`}
    >
      <header className="flex shrink-0 items-center gap-2.5 border-b border-line py-2 pr-2 pl-3.5">
        <StickyNote className="size-4 shrink-0 text-ink2" aria-hidden />
        <h2 className="flex-1 text-[13px] leading-[18px] font-semibold">Quick note</h2>
        <button
          type="button"
          onClick={() => void requestClose()}
          disabled={busy}
          aria-label="Close"
          title="Close (Esc)"
          className={HEADER_BUTTON}
        >
          <X aria-hidden />
        </button>
      </header>

      {phase === "saved" && saved ? (
        <div className="flex flex-col gap-3 p-4" aria-live="polite">
          <div className="flex min-w-0 flex-col gap-0.5">
            <StatusMark tone="ok" className="text-[13px] font-semibold">
              Added to {shortDay(saved.day)}
              {saved.time ? ` at ${saved.time}` : ""}
            </StatusMark>
            <p className="truncate pl-[19px] text-xs text-ink2">{saved.title || "Your note"} — on that day&apos;s planner page.</p>
          </div>
          <div className="flex gap-2">
            <button ref={openNotesRef} type="button" onClick={openInNotes} className="rn-btn rn-btn-pri flex-1">
              Open in Notes
            </button>
            <button type="button" onClick={addAnother} className="rn-btn flex-1">
              Add another
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* The only scroll box, and so the edge BlockNote's slash menu and toolbar are clipped to:
              the note card itself grows with its text rather than scrolling inside a small box. */}
          <div ref={scrollRef} className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3.5 py-3">
            {/* when */}
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 text-[11px] text-ink2">
              <label className="flex items-center gap-1.5">
                Date
                <input
                  type="date"
                  value={day}
                  required
                  disabled={busy}
                  onChange={(e) => {
                    setDay(e.target.value);
                    setError(null);
                  }}
                  className="rn-in w-[128px]"
                />
              </label>
              <label className="flex items-center gap-1.5">
                Time (optional)
                <input type="time" value={time} step={300} disabled={busy} onChange={(e) => setTime(e.target.value)} className="rn-in w-[104px]" />
              </label>
              {time && (
                <button type="button" onClick={() => setTime("")} disabled={busy} className="rn-btn rn-btn-quiet rn-btn-sm">
                  Remove the time
                </button>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Pick a day">
              {chips.map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  onClick={() => {
                    setDay(chip.day);
                    setError(null);
                  }}
                  disabled={busy}
                  aria-pressed={day === chip.day}
                  className="rn-chip"
                >
                  {chip.label}
                </button>
              ))}
            </div>

            {/* the note */}
            <div
              className={`minichat-note relative min-h-[150px] shrink-0 rounded-lg border transition-colors focus-within:border-acc! motion-reduce:transition-none ${
                busy ? "pointer-events-none opacity-70" : ""
              }`}
              style={{ background: dark ? swatch.dark : swatch.light, borderColor: `${swatch.ink}33` }}
              onInput={markInput}
              onKeyDown={(e) => {
                if (!(e.metaKey || e.ctrlKey) || e.key !== "Enter") lastInputAt.current = Date.now();
              }}
              onPaste={markInput}
              onDrop={markInput}
            >
              <NoteBody
                key={editorKey}
                ref={body}
                markdown={markdownRef.current}
                onChange={onEditorChange}
                onDone={() => void requestClose(true)}
                placeholder="Write a note… type / for lists, checklists, headings"
              />
            </div>

            {error && (
              <div
                role="alert"
                className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line2 bg-sunk px-3 py-2 text-xs leading-[18px]"
              >
                <StatusMark tone="bad" wrap className="flex-[1_1_180px]">
                  {error}
                </StatusMark>
                {noteHasContent(markdown) && (
                  <button type="button" onClick={() => void save()} className="rn-btn rn-btn-sm">
                    Retry
                  </button>
                )}
              </div>
            )}
          </div>

          {/* colour + save — stays in view however long the note gets */}
          <div className="shrink-0 border-t border-line px-3.5 pt-2.5 pb-2">
            <div className="flex items-center gap-2">
              {/* Swatches name a colour, so they are drawn in its light tone in both themes: the dark
                  note tones sit within a hair of this panel (green is the panel's own colour), and
                  swatches filled with them vanish. The note card above shows the dark tone. */}
              <div className="flex items-center gap-1" role="group" aria-label="Note colour">
                {(Object.keys(NOTE_COLORS) as NoteColor[]).map((key) => {
                  const c = NOTE_COLORS[key];
                  return (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={color === key}
                      aria-label={c.label}
                      title={c.label}
                      disabled={busy}
                      onClick={() => setColor(key)}
                      className="flex size-6 cursor-pointer items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-acc disabled:cursor-not-allowed"
                    >
                      <span
                        aria-hidden
                        className={`size-4 rounded-full border border-line2 ${color === key ? "ring-2 ring-acc ring-offset-2 ring-offset-panel" : ""}`}
                        style={{ background: c.light }}
                      />
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => void save()}
                disabled={busy || !(touched || noteHasContent(markdown)) || !isDayKey(day)}
                aria-keyshortcuts="Meta+Enter Control+Enter"
                title={`Save (${shortcut("↵")})`}
                className="rn-btn rn-btn-pri ml-auto min-w-0 shrink"
              >
                {busy ? (
                  <>
                    <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden /> Saving…
                  </>
                ) : (
                  <span className="truncate">Save to {isDayKey(day) ? shortDay(day) : "…"}</span>
                )}
              </button>
            </div>
            <p className="mt-1.5 text-right text-[11px] text-ink3">
              {shortcut("↵")} to save · Esc to close
            </p>
          </div>
        </>
      )}

      {confirming && (
        <div
          role="alertdialog"
          aria-labelledby="quicknote-discard-title"
          aria-describedby="quicknote-discard-detail"
          onKeyDown={keepFocusInside}
          className="absolute inset-0 z-10 flex items-center justify-center rounded-xl bg-panel p-5 max-sm:rounded-b-none"
        >
          <div className="w-full max-w-[290px]">
            <h3 id="quicknote-discard-title" className="text-[13px] font-semibold">
              Discard this note?
            </h3>
            <p id="quicknote-discard-detail" className="mt-1.5 text-xs leading-[18px] text-ink2">
              It hasn&apos;t been saved, so what you wrote will be lost.
            </p>
            <div className="mt-4 flex gap-2">
              <button
                ref={keepRef}
                type="button"
                onClick={() => setConfirming(false)}
                className="rn-btn"
              >
                Keep writing
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirming(false);
                  onClosed();
                }}
                className="rn-btn rn-btn-danger"
              >
                Discard note
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

export default QuickNote;
