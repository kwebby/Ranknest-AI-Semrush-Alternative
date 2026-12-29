"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Check, ClipboardCheck, Eye, ImageOff, LoaderCircle, Pencil, Plus, RotateCcw, Search, SlidersHorizontal, SquareArrowOutUpRight, SquareDashed, X } from "lucide-react";
import {
  choiceFieldShown,
  choiceTextMax,
  choiceValuesShown,
  isInAppHref,
  parseCustomColors,
  type RunChoice,
  type RunChoiceField,
  type RunChoiceOption,
  type RunChoicePreview,
} from "@/lib/ai/agent/protocol";
import { Markdown } from "@/components/ui/Markdown";
import { SiteText } from "@/components/v2/SiteIcon";
import { pictureUrl } from "@/lib/pictures/url";
import { SPEND_ICON, SpendCost } from "./ConfirmCard";
import { CHAT_CARD, QUIET, TEXT_BUTTON } from "./tone";

/**
 * The card a run stops at when a tool needs the user to choose before it goes on — a carousel's
 * template, its colours, the brand — or to approve a document before the next step (an outline
 * before the piece is written, a slide script before images are painted: kit.askApproval)
 * (lib/ai/agent/protocol.ts RunChoice). It sits where the confirm card sits (./ConfirmCard), in AI
 * chat, the Dock (`compact`) and X Master's chat.
 *
 * A card with a `preview` shows that document first, rendered by the app's own Markdown (no raw
 * HTML, pictures only from the app) in a pane that scrolls on its own, with "Open full draft" when
 * the draft has a page. When one of the fields `editsPreview`, an Edit toggle turns the pane into a
 * plain monospace text box holding the Markdown (a count against the limit, Reset to the original)
 * and back; the rendered view then shows the edited text.
 *
 * Each choice field is a native radio group, so arrow keys move the choice and Tab leaves the group:
 *   gallery  small cover tiles in a grid that fits the width; the frame takes the covers' own shape
 *            (read from the first one that loads), a ring and a check mark the pick; a search box
 *            when there are more than 12, and the rest behind "Show all". "No template" (id
 *            "none", no cover) is a tile of its own, "Style default", not a picture that failed;
 *   palette  swatch rows (an option that follows another field — `colorsFrom`, "the brand's
 *            colours" — shows that field's current pick live), plus up to five colour pickers when
 *            the field takes custom colours;
 *   brand    the user's brands: swatch, logo, name and one line;
 *   single   a row of chips when every option is a short label (a size, a slide count), else a
 *            radio list;
 *   text     a labelled box (one line, or several with `multiline`), with a count once it nears
 *            its limit.
 * Rows sit two to a line on a wide card. A setup card is still taller than a short chat window,
 * so the buttons stay at the bottom of the window while any of the card is in view (the chat
 * scrolls a new card's top into view: ./cardScroll).
 * A field with `showWhen` ("What should change?" while Ask for changes is picked) opens and closes
 * in place — no motion with reduced motion — takes focus as it opens, and is neither sent nor
 * kept while closed (the server keeps its default).
 *
 * The primary button reads the picked option's own words ("Revise"), else the card's ("Approve &
 * write"), else Continue; Cancel closes the card without choosing (the tool then does not go on).
 * When the card is also a spend's approval (`spend`) the confirm card's cost line sits right above
 * the buttons. Only the button sends (or Ctrl/Cmd+Enter in a text box): Enter on a radio picks it
 * (formKeys), Enter in the search box does nothing. Escape in a text or search box stays there
 * (it clears the search) instead of closing the Dock. An emptied editor is refused at Approve with
 * the reason over the box: the server would not paint the original nobody saw last either. `busy`
 * while the answer is on its way, `error` when it did not arrive — as on the confirm card.
 * Pictures are only the app's own saved files (`picture`), checked as the browser will read them: the
 * server checks too, but an address like "/./api/cron" would pass its check and run that route.
 */

const MAX_CUSTOM_COLORS = 5;
/** More options than this get a search box. */
const SEARCH_FROM = 12;
/** A text box shows its count from this share of its limit on (the preview editor always does). */
const COUNT_FROM = 0.8;

/** A tool, and so an AI, may have chosen the address. */
const picture = (url: string | undefined): string | null => pictureUrl(url, { untrusted: true });
const customValue = (colors: string[]) => `custom:${colors.join(",")}`;
const count = (n: number) => n.toLocaleString("en-US");

/** The colours an option shows: its own, or those of the pick in the field it follows. */
function swatchOf(option: RunChoiceOption, choice: RunChoice, values: Record<string, string>, depth = 0): string[] {
  if (!option.colorsFrom || depth > 1) return option.colors ?? [];
  const field = choice.fields.find((f) => f.key === option.colorsFrom);
  const picked = field ? values[field.key] : undefined;
  if (!field || !picked) return option.colors ?? [];
  const custom = parseCustomColors(picked);
  if (custom) return custom;
  const source = field.options.find((o) => o.id === picked);
  return source ? swatchOf(source, choice, values, depth + 1) : (option.colors ?? []);
}

/**
 * The primary button's words: the first showing field whose pick carries its own (Approve's
 * "Approve & write", Revise's "Revise"), else the card's, else Continue.
 */
export function submitLabelOf(choice: RunChoice, values: Record<string, string>): string {
  for (const f of choice.fields) {
    if (f.kind === "text" || !choiceFieldShown(f, values)) continue;
    const words = f.options.find((o) => o.id === values[f.key])?.submitLabel;
    if (words) return words;
  }
  return choice.submitLabel || "Continue";
}

/**
 * Enter on a radio (or a checkbox) picks it: a form submits itself on Enter in such a field, and
 * the card may be a spend's approval — Enter on "Approve & paint 6 slides" painted six images.
 * Only the button sends (and Ctrl/Cmd+Enter from a text box, below).
 */
export function formKeys(e: Pick<KeyboardEvent<HTMLElement>, "key" | "target" | "preventDefault" | "metaKey" | "ctrlKey">) {
  if (e.key !== "Enter") return;
  const el = e.target as HTMLInputElement | null;
  if (el?.tagName !== "INPUT" || (el.type !== "radio" && el.type !== "checkbox")) return;
  e.preventDefault();
  if (el.type === "radio" && !el.checked && !el.disabled) el.click();
}

/** The gallery's search box: Enter is not Continue; Escape clears the search and stays in the card (the Dock closes on Escape). */
export function searchKeys(e: Pick<KeyboardEvent<HTMLInputElement>, "key" | "preventDefault">, clear: () => void) {
  if (e.key === "Enter") e.preventDefault();
  else if (e.key === "Escape") {
    e.preventDefault();
    clear();
  }
}

/** A single field drawn as chips: short labels with no line under them, a handful at most. */
export const chipField = (field: RunChoiceField): boolean =>
  field.kind === "single" && field.options.length <= 8 && field.options.every((o) => !o.detail && o.label.length <= 40);

/** Ctrl/Cmd+Enter sends the card from a text box; Escape stays with the box (the Dock would close on it). */
function textKeys(e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>, multiline: boolean) {
  if (e.key === "Escape") {
    e.preventDefault();
    return;
  }
  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
  if (e.metaKey || e.ctrlKey) {
    e.preventDefault();
    e.currentTarget.form?.requestSubmit();
  } else if (!multiline) {
    // Enter in a one-line box is not an answer: the card may be a spend's approval.
    e.preventDefault();
  }
}

export function ChoiceCard({
  choice,
  onSubmit,
  onCancel,
  busy = false,
  error = null,
  compact = false,
}: {
  choice: RunChoice;
  /** One value per SHOWING field: an option id, "custom:#rrggbb,…" for a palette's own colours, or text. */
  onSubmit: (values: Record<string, string>) => void;
  onCancel: () => void;
  busy?: boolean;
  error?: string | null;
  /** The Dock's mini chat: tighter, smaller tiles, fewer shown at first, a shorter preview. */
  compact?: boolean;
}) {
  const titleId = useId();
  const detailId = useId();
  const costId = useId();
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(choice.fields.map((f) => [f.key, f.default])));
  /** A palette's own colours, kept while the user tries another option and comes back. */
  const [customs, setCustoms] = useState<Record<string, string[]>>(() => {
    const start: Record<string, string[]> = {};
    for (const f of choice.fields) {
      const colors = parseCustomColors(f.default);
      if (colors) start[f.key] = colors;
    }
    return start;
  });
  const [editing, setEditing] = useState(false);
  /** Approve was pressed with the editor emptied: said over the box until the text changes. */
  const [emptied, setEmptied] = useState(false);

  // What counts now: a closed field reads as its default, so it can open nothing itself.
  const counted = choiceValuesShown(choice.fields, values);
  const shown = (f: RunChoiceField) => choiceFieldShown(f, counted);
  const editor = choice.preview ? choice.fields.find((f) => f.kind === "text" && f.editsPreview) : undefined;
  const approval = !!choice.preview;

  const pick = (key: string, value: string) => {
    if (editor && key === editor.key) setEmptied(false);
    setValues((v) => ({ ...v, [key]: value }));
  };
  const setCustom = (field: RunChoiceField, colors: string[]) => {
    setCustoms((c) => ({ ...c, [field.key]: colors }));
    pick(field.key, customValue(colors));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    // An emptied document is not an approval of the one shown before (Ask for changes still works:
    // it rewrites the document as it was). The box opens so the user can write or Reset.
    if (editor && counted.decision !== "revise" && !String(values[editor.key] ?? "").trim()) {
      setEmptied(true);
      setEditing(true);
      return;
    }
    // Only what is showing goes: notes typed before the user went back to Approve are not a request.
    onSubmit(Object.fromEntries(choice.fields.filter(shown).map((f) => [f.key, values[f.key]])));
  };

  const Icon = approval ? ClipboardCheck : SlidersHorizontal;
  const SpendIcon = choice.spend ? SPEND_ICON[choice.spend] : null;

  return (
    <div
      role="group"
      aria-labelledby={titleId}
      aria-describedby={[choice.detail ? detailId : "", choice.spend ? costId : ""].filter(Boolean).join(" ") || undefined}
      data-waiting-card={choice.id}
      className={`${CHAT_CARD} bg-sunk text-[13px] leading-5 text-ink ${compact ? "p-3" : "p-4"}`}
    >
      <div className="flex items-start gap-3">
        <span className="flex size-[34px] shrink-0 items-center justify-center rounded-[9px] bg-raise">
          <Icon className="size-[18px]" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p id={titleId} className="text-[14px] font-semibold [overflow-wrap:anywhere]">
            <SiteText untrusted>{choice.title}</SiteText>
          </p>
          {choice.detail && (
            <p id={detailId} className="mt-[3px] text-ink2 [overflow-wrap:anywhere]">
              <SiteText untrusted>{choice.detail}</SiteText>
              {approval && " Waiting up to 60 min."}
            </p>
          )}
        </div>
      </div>

      <form onSubmit={submit} onKeyDown={formKeys} className={`mt-4 border-t border-line pt-4 ${compact ? "-mx-3 px-3" : "-mx-4 px-4"}`}>
        {choice.preview && (
          <PreviewPane
            preview={choice.preview}
            editor={editor}
            text={editor ? values[editor.key] : choice.preview.markdown}
            editing={!!editor && editing}
            onEditing={setEditing}
            onText={(text) => editor && pick(editor.key, text)}
            compact={compact}
            disabled={busy}
            invalid={emptied ? `${choice.preview.title ? `“${choice.preview.title}”` : "The draft"} is empty — Reset it, or write it, before approving.` : null}
          />
        )}
        <div className={choice.preview ? "mt-4" : ""}>
          {choice.fields
            .filter((field) => field !== editor)
            .map((field, i) => (
              <Reveal key={field.key} shown={shown(field)} conditional={!!field.showWhen} gap={i > 0}>
                {field.kind === "text" ? (
                  <TextField field={field} value={values[field.key] ?? ""} disabled={busy} onChange={(v) => pick(field.key, v)} />
                ) : (
                  <FieldSet field={field}>
                    {field.kind === "gallery" ? (
                      <Gallery field={field} value={values[field.key]} compact={compact} disabled={busy} onPick={(v) => pick(field.key, v)} />
                    ) : chipField(field) ? (
                      <Chips field={field} value={values[field.key]} disabled={busy} onPick={(v) => pick(field.key, v)} />
                    ) : (
                      <Rows
                        field={field}
                        choice={choice}
                        values={values}
                        custom={customs[field.key]}
                        disabled={busy}
                        wide={!compact}
                        onPick={(v) => pick(field.key, v)}
                        onCustom={(colors) => setCustom(field, colors)}
                      />
                    )}
                  </FieldSet>
                )}
              </Reveal>
            ))}
        </div>

        {choice.spend && SpendIcon && (
          <div className="mt-4 flex items-start gap-2.5">
            <SpendIcon className="mt-px size-4 shrink-0 text-ink2" aria-hidden />
            <SpendCost spend={choice.spend} id={costId} className="min-w-0 flex-1" />
          </div>
        )}
        {/* Stays at the bottom of the chat while the card is in view: a setup card is taller than a
            short window, and the buttons must not be a scroll away. Its own background, so what
            scrolls under it does not show through; it sits in place once the card's end is reached.
            A sticky box stops at the chat's padding, so it reaches down over it (--chat-pad-b, set
            by each chat's scroll box) — or the next row of the card shows below the buttons. */}
        <div
          className={`sticky bottom-[calc(var(--chat-pad-b,0px)*-1)] z-[1] mt-4 flex flex-wrap items-center justify-end gap-2 rounded-b-[13px] border-t border-line bg-sunk ${
            compact ? "-mx-3 -mb-3 p-3" : "-mx-4 -mb-4 px-4 py-3"
          }`}
        >
          {error && (
            <p role="alert" className="basis-full font-medium text-danger">
              {error}
            </p>
          )}
          {busy && (
            <span role="status" className="mr-auto inline-flex items-center gap-1.5 text-xs text-ink2">
              <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> {approval ? "Sending your answer…" : "Sending your choice…"}
            </span>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="rn-btn rn-btn-lg"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="rn-btn rn-btn-lg rn-btn-pri"
          >
            {submitLabelOf(choice, counted)}
          </button>
        </div>
      </form>
    </div>
  );
}

/* ------------------------------------------------------------------ the document */

/** An in-app link, opened in place (modifier and middle clicks keep the browser's meaning). */
function OpenFullDraft({ href }: { href: string }) {
  const router = useRouter();
  const open = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    router.push(href);
  };
  return (
    <a
      href={href}
      onClick={open}
      className="rn-btn rn-btn-quiet rn-btn-sm"
    >
      <SquareArrowOutUpRight aria-hidden /> Open full draft
    </a>
  );
}

/**
 * The document being approved: rendered, or — with an editable preview and Edit on — the Markdown
 * in a monospace box. Controlled, so the tests can draw both states. The rendered pane is a
 * focusable region, so the keyboard can scroll it.
 */
export function PreviewPane({
  preview,
  editor,
  text,
  editing,
  onEditing,
  onText,
  compact = false,
  disabled = false,
  invalid = null,
}: {
  preview: RunChoicePreview;
  /** The field that holds the edited document, when the preview can be edited. */
  editor?: RunChoiceField;
  /** What the pane shows: the edited text, else the preview's own. */
  text: string;
  editing: boolean;
  onEditing: (editing: boolean) => void;
  onText: (text: string) => void;
  compact?: boolean;
  disabled?: boolean;
  /** Why the edited text cannot be approved (it is empty), said over the box. */
  invalid?: string | null;
}) {
  const paneId = useId();
  const countId = useId();
  const invalidId = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const turnedOn = useRef(false);
  const max = editor ? choiceTextMax(editor) : 0;
  const changed = !!editor && text !== editor.default;
  const label = preview.title || "Draft";
  const height = compact ? "max-h-[32vh]" : "max-h-[50vh]";

  // Into the box when the user turns editing on (not when the card first draws), or when Approve
  // was refused because the box is empty.
  useEffect(() => {
    if (editing && turnedOn.current) box.current?.focus();
    turnedOn.current = false;
  }, [editing]);
  useEffect(() => {
    if (invalid) box.current?.focus();
  }, [invalid]);

  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
        <p className="min-w-0 flex-1 text-xs font-semibold [overflow-wrap:anywhere]">{label}</p>
        {editor && (
          <button
            type="button"
            disabled={disabled}
            aria-pressed={editing}
            aria-controls={paneId}
            onClick={() => {
              turnedOn.current = !editing;
              onEditing(!editing);
            }}
            className="rn-btn rn-btn-quiet rn-btn-sm"
          >
            {editing ? <Eye aria-hidden /> : <Pencil aria-hidden />}
            {editing ? "Preview" : "Edit"}
          </button>
        )}
        {preview.href && isInAppHref(preview.href) && <OpenFullDraft href={preview.href} />}
      </div>
      {editing && editor ? (
        <div id={paneId}>
          <label htmlFor={`${paneId}-text`} className="sr-only">
            Edit {label} (Markdown)
          </label>
          {/* Above the box, not under it: a tall box puts what is below it under the card's buttons. */}
          {invalid && (
            <p id={invalidId} role="alert" className="mb-1.5 font-medium text-danger">
              {invalid}
            </p>
          )}
          <textarea
            ref={box}
            id={`${paneId}-text`}
            value={text}
            maxLength={max}
            disabled={disabled}
            spellCheck
            aria-describedby={invalid ? `${invalidId} ${countId}` : countId}
            aria-invalid={invalid ? true : undefined}
            onChange={(e) => onText(e.target.value)}
            onKeyDown={(e) => textKeys(e, true)}
            className={`rn-in block resize-y font-mono leading-5 disabled:opacity-60 ${compact ? "h-[32vh]" : "h-[50vh]"}`}
          />
          <div className="mt-1 flex items-center gap-2">
            <span id={countId} className={`text-[11px] tabular-nums ${text.length >= max ? "font-bold text-danger" : QUIET}`}>
              {count(text.length)} / {count(max)} characters
            </span>
            <button
              type="button"
              disabled={disabled || !changed}
              onClick={() => {
                onText(editor.default);
                box.current?.focus();
              }}
              className="rn-btn rn-btn-quiet rn-btn-sm ml-auto"
            >
              <RotateCcw aria-hidden /> Reset
            </button>
          </div>
        </div>
      ) : (
        <div
          id={paneId}
          role="region"
          aria-label={label}
          tabIndex={0}
          className={`${height} overflow-y-auto overscroll-contain rounded-[10px] border border-line bg-panel px-4 py-3.5 focus-visible:outline-2 focus-visible:outline-acc`}
        >
          <Markdown text={text} compact images="local" />
          {changed && <p className={`mt-2 border-t border-line pt-1.5 text-[11px] ${QUIET}`}>Showing your edits.</p>}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ fields */

/**
 * A field that may close (showWhen): it opens and closes in place by its height and fades, with no
 * motion under reduced motion; while closed it is out of the tab order and the accessibility tree
 * (inert). It takes focus as it opens, so the user types straight into "What should change?".
 */
function Reveal({ shown, conditional, gap, children }: { shown: boolean; conditional: boolean; gap: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const was = useRef(shown);
  useEffect(() => {
    if (shown && !was.current) box.current?.querySelector<HTMLElement>("textarea, input:not([type=hidden]), select")?.focus({ preventScroll: true });
    was.current = shown;
  }, [shown]);
  if (!conditional) return <div className={gap ? "mt-5" : ""}>{children}</div>;
  // The gap above sits inside the part that folds away, so a closed field leaves no space behind.
  return (
    <div
      ref={box}
      inert={!shown}
      aria-hidden={!shown || undefined}
      data-shown={shown ? "true" : "false"}
      className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${shown ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}
    >
      <div className={`min-h-0 overflow-hidden ${gap ? "pt-5" : ""}`}>{children}</div>
    </div>
  );
}

/** A text the user types: one line, or a box with `multiline`; the count shows near the limit. */
function TextField({ field, value, disabled, onChange }: { field: RunChoiceField; value: string; disabled: boolean; onChange: (value: string) => void }) {
  const id = useId();
  const max = choiceTextMax(field);
  const near = value.length >= max * COUNT_FROM;
  const describedBy = [field.hint ? `${id}-hint` : "", near ? `${id}-count` : ""].filter(Boolean).join(" ") || undefined;
  const common = {
    id,
    value,
    maxLength: max,
    disabled,
    placeholder: field.placeholder,
    "aria-describedby": describedBy,
    className:
      "rn-in block disabled:opacity-60",
  };
  return (
    <div className="min-w-0 p-0.5">
      <label htmlFor={id} className="text-xs font-semibold">
        {field.label}
      </label>
      {field.hint && (
        <p id={`${id}-hint`} className={`text-[11px] leading-4 ${QUIET}`}>
          {field.hint}
        </p>
      )}
      <div className="mt-1.5">
        {field.multiline ? (
          <textarea {...common} rows={3} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => textKeys(e, true)} className={`${common.className} resize-y`} />
        ) : (
          <input {...common} type="text" onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => textKeys(e, false)} />
        )}
      </div>
      {near && (
        <p id={`${id}-count`} className={`mt-1 text-right text-[11px] tabular-nums ${value.length >= max ? "font-bold text-danger" : QUIET}`}>
          {count(value.length)} / {count(max)}
        </p>
      )}
    </div>
  );
}

function FieldSet({ field, children }: { field: RunChoiceField; children: ReactNode }) {
  const hintId = useId();
  return (
    <fieldset className="min-w-0" aria-describedby={field.hint ? hintId : undefined}>
      <legend className="text-xs font-semibold">{field.label}</legend>
      {field.hint && (
        <p id={hintId} className={`text-[11px] leading-4 ${QUIET}`}>
          {field.hint}
        </p>
      )}
      <div className="mt-2">{children}</div>
    </fieldset>
  );
}

/** Cover tiles. The radio is the tile's own (hidden) input, so the group keys work as in a list. */
function Gallery({
  field,
  value,
  compact,
  disabled,
  onPick,
}: {
  field: RunChoiceField;
  value: string;
  compact: boolean;
  disabled: boolean;
  onPick: (value: string) => void;
}) {
  const name = useId();
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  /** The covers' own shape, from the first that loads; 4:5 (a carousel slide) until then. */
  const [ratio, setRatio] = useState("4 / 5");
  const measured = useRef(false);
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  /** How many tiles fit across, read from the laid-out grid (0 until it is). */
  const [cols, setCols] = useState(0);
  const gridRef = useCallback((el: HTMLDivElement | null) => {
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setCols(getComputedStyle(el).gridTemplateColumns.split(" ").filter(Boolean).length));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const q = query.trim().toLowerCase();
  const matching = q ? field.options.filter((o) => `${o.label} ${o.detail ?? ""}`.toLowerCase().includes(q)) : field.options;
  // Two rows of small tiles, however many fit across: three in the Dock, five on a wide card (the
  // count before the grid is laid out).
  const first = cols ? cols * 2 : compact ? 6 : 10;
  let shown = all ? matching : matching.slice(0, first);
  // The current pick stays on screen, even when it sits past the first few.
  const picked = matching.find((o) => o.id === value);
  if (picked && !shown.includes(picked)) shown = [...shown, picked];
  const hidden = matching.length - shown.length;

  return (
    <div>
      {field.options.length > SEARCH_FROM && (
        <div className="relative mb-2">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink3" aria-hidden />
          <input
            type="search"
            value={query}
            disabled={disabled}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => searchKeys(e, () => setQuery(""))}
            placeholder={`Search ${field.label.toLowerCase()}…`}
            aria-label={`Search ${field.label.toLowerCase()}`}
            className="rn-in pl-8 disabled:opacity-60"
          />
        </div>
      )}
      {matching.length === 0 ? (
        <p role="status" className={`flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-line2 px-3 py-2.5 text-xs ${QUIET}`}>
          Nothing matches “{query.trim()}”.
          <button
            type="button"
            onClick={() => setQuery("")}
            className={TEXT_BUTTON}
          >
            Clear the search
          </button>
        </p>
      ) : (
        <div ref={gridRef} className="grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-2">
          {shown.map((o) => {
            const checked = o.id === value;
            const src = picture(o.imageUrl);
            return (
              <label key={o.id} className={`relative block min-w-0 ${disabled ? "cursor-not-allowed opacity-70" : "cursor-pointer"}`}>
                <input
                  type="radio"
                  name={name}
                  value={o.id}
                  checked={checked}
                  disabled={disabled}
                  onChange={() => onPick(o.id)}
                  className="peer sr-only"
                />
                <span
                  className={`block overflow-hidden rounded-lg border-2 bg-panel transition-colors motion-reduce:transition-none peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-acc ${
                    checked ? "border-acc" : "border-line hover:border-line2"
                  }`}
                  style={{ aspectRatio: ratio }}
                >
                  {o.id === "none" && !src ? (
                    // "No template" is a choice, drawn as one: not the broken-picture fallback.
                    <span className="flex h-full w-full flex-col items-center justify-center gap-1 px-1 text-center text-ink2">
                      <SquareDashed className="h-5 w-5" aria-hidden />
                      <span className="text-[11px] leading-tight">Style default</span>
                    </span>
                  ) : src && !broken.has(o.id) ? (
                    // eslint-disable-next-line @next/next/no-img-element -- an app file of unknown size, shown as it is
                    <img
                      src={src}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      className="h-full w-full object-contain"
                      onLoad={(e) => {
                        const img = e.currentTarget;
                        if (measured.current || !img.naturalWidth || !img.naturalHeight) return;
                        measured.current = true;
                        setRatio(`${img.naturalWidth} / ${img.naturalHeight}`);
                      }}
                      onError={() => setBroken((b) => new Set(b).add(o.id))}
                    />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center text-ink3">
                      <ImageOff className="h-5 w-5" aria-hidden />
                    </span>
                  )}
                </span>
                {checked && (
                  <span className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-acc text-on-acc ring-2 ring-panel">
                    <Check className="h-3 w-3" aria-hidden />
                  </span>
                )}
                <span
                  className={`mt-1.5 block truncate text-[11px] ${checked ? "font-semibold" : QUIET}`}
                  title={o.label}
                >
                  {o.label}
                </span>
              </label>
            );
          })}
        </div>
      )}
      {(hidden > 0 || (all && matching.length > first)) && (
        <button
          type="button"
          onClick={() => setAll((a) => !a)}
          aria-expanded={all}
          className="rn-btn rn-btn-quiet rn-btn-sm mt-2"
        >
          {all ? "Show fewer" : `Show all ${matching.length}`}
        </button>
      )}
    </div>
  );
}

/** A row per option (palette, brand, single), with the palette's own colours under it. */
function Rows({
  field,
  choice,
  values,
  custom,
  disabled,
  wide = false,
  onPick,
  onCustom,
}: {
  field: RunChoiceField;
  choice: RunChoice;
  values: Record<string, string>;
  custom: string[] | undefined;
  disabled: boolean;
  /** AI chat's card: two rows to a line from a small-tablet width on (the Dock's stays one). */
  wide?: boolean;
  onPick: (value: string) => void;
  onCustom: (colors: string[]) => void;
}) {
  const name = useId();
  const value = values[field.key];
  const isCustom = parseCustomColors(value) !== null;
  const takesCustom = field.kind === "palette" && !!field.allowCustom;

  const startCustom = () => {
    if (custom?.length) return onCustom(custom);
    // Start from what was picked, so "a little darker" is one change, not five.
    const from = field.options.find((o) => o.id === value);
    const seed = from ? swatchOf(from, choice, values) : [];
    onCustom(seed.length ? seed.slice(0, MAX_CUSTOM_COLORS) : ["#14532d"]);
  };

  return (
    <div className={`grid gap-1.5 ${wide ? "sm:grid-cols-2" : ""}`}>
      {field.options.map((o) => (
        <Row
          key={o.id}
          name={name}
          checked={o.id === value}
          disabled={disabled}
          onPick={() => onPick(o.id)}
          label={o.label}
          detail={o.detail}
          colors={field.kind === "single" ? undefined : swatchOf(o, choice, values)}
          mark={field.kind === "brand" ? picture(o.imageUrl) : null}
        />
      ))}
      {takesCustom && (
        <Row
          name={name}
          checked={isCustom}
          disabled={disabled}
          onPick={startCustom}
          label="Custom colours"
          detail={`Pick up to ${MAX_CUSTOM_COLORS}.`}
          colors={custom ?? []}
        />
      )}
      {takesCustom && isCustom && <CustomColors colors={parseCustomColors(value)!} disabled={disabled} onChange={onCustom} />}
    </div>
  );
}

/**
 * A short single choice (a size, a slide count, how many variations) as a row of chips instead of
 * a list a line each. Still one native radio group: arrow keys move the pick, Tab leaves it.
 */
function Chips({ field, value, disabled, onPick }: { field: RunChoiceField; value: string; disabled: boolean; onPick: (value: string) => void }) {
  const name = useId();
  return (
    <div className="flex flex-wrap gap-1.5">
      {field.options.map((o) => {
        const checked = o.id === value;
        return (
          <label key={o.id} className={`relative min-w-0 ${disabled ? "cursor-not-allowed opacity-70" : "cursor-pointer"}`}>
            <input type="radio" name={name} value={o.id} checked={checked} disabled={disabled} onChange={() => onPick(o.id)} className="peer sr-only" />
            <span
              className={`inline-flex min-h-8 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition-colors motion-reduce:transition-none peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-acc ${
                checked
                  ? "border-acc bg-tint text-ink"
                  : "border-line2 text-ink2 hover:bg-raise hover:text-ink"
              }`}
            >
              {checked && <Check className="size-3 shrink-0 text-acc-ink" aria-hidden />}
              {o.label}
            </span>
          </label>
        );
      })}
    </div>
  );
}

function Row({
  name,
  checked,
  disabled,
  onPick,
  label,
  detail,
  colors,
  mark = null,
}: {
  name: string;
  checked: boolean;
  disabled: boolean;
  onPick: () => void;
  label: string;
  detail?: string;
  colors?: string[];
  /** The brand's logo: an address `picture` has checked. */
  mark?: string | null;
}) {
  const [markFailed, setMarkFailed] = useState(false);
  return (
    <label
      className={`flex min-h-[46px] min-w-0 items-center gap-2.5 rounded-md border px-2.5 py-[7px] transition-colors motion-reduce:transition-none ${
        disabled ? "cursor-not-allowed opacity-70" : "cursor-pointer"
      } ${checked ? "border-acc bg-tint" : "border-line2 hover:bg-raise"}`}
    >
      <input
        type="radio"
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={onPick}
        className="size-4 shrink-0 accent-(--acc) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-acc"
      />
      {colors && <Swatch colors={colors} />}
      {mark && !markFailed && (
        // eslint-disable-next-line @next/next/no-img-element -- the brand's own logo, an app file
        <img src={mark} alt="" className="size-6 shrink-0 rounded object-contain" onError={() => setMarkFailed(true)} />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-medium" title={label}>
          <SiteText untrusted>{label}</SiteText>
        </span>
        {detail && <span className={`block text-[11px] leading-4 [overflow-wrap:anywhere] ${QUIET}`}>{detail}</span>}
      </span>
    </label>
  );
}

/** Colour chips side by side; an empty one says there are none rather than showing nothing. */
function Swatch({ colors }: { colors: string[] }) {
  if (!colors.length) {
    return <span aria-hidden className="h-5 w-10 shrink-0 rounded-md border border-dashed border-line2" />;
  }
  return (
    <span aria-hidden className="flex h-5 shrink-0 overflow-hidden rounded-md ring-1 ring-line2">
      {colors.slice(0, MAX_CUSTOM_COLORS).map((c, i) => (
        <span key={i} className="h-full w-3.5" style={{ backgroundColor: c }} />
      ))}
    </span>
  );
}

/** Up to five native colour pickers, each with its hex and a remove button. */
function CustomColors({ colors, disabled, onChange }: { colors: string[]; disabled: boolean; onChange: (colors: string[]) => void }) {
  return (
    <div role="group" aria-label="Custom colours" className="col-span-full ml-6 flex flex-wrap items-center gap-1.5">
      {colors.map((c, i) => (
        <span key={i} className="inline-flex items-center gap-1 rounded-md border border-line2 bg-panel py-0.5 pl-0.5 pr-1">
          <input
            type="color"
            value={c}
            disabled={disabled}
            aria-label={`Colour ${i + 1}`}
            onChange={(e) => onChange(colors.map((x, j) => (j === i ? e.target.value.toLowerCase() : x)))}
            className="h-7 w-7 cursor-pointer rounded-md border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-acc disabled:cursor-not-allowed"
          />
          <span className="font-mono text-[11px] text-ink2">{c}</span>
          <button
            type="button"
            disabled={disabled || colors.length <= 1}
            onClick={() => onChange(colors.filter((_, j) => j !== i))}
            aria-label={`Remove colour ${i + 1}`}
            className="cursor-pointer rounded p-1 text-ink2 hover:text-danger focus-visible:outline-2 focus-visible:outline-acc disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:text-ink2"
          >
            <X className="h-3 w-3" aria-hidden />
          </button>
        </span>
      ))}
      {colors.length < MAX_CUSTOM_COLORS && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChange([...colors, colors.at(-1) ?? "#14532d"])}
          className="rn-chip"
        >
          <Plus aria-hidden /> Add colour
        </button>
      )}
    </div>
  );
}
