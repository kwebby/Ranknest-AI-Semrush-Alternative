/**
 * The live AI chat runs of this server process.
 *
 * A run is one chat turn the server works through on its own (./loop.ts runAgent), so it outlives
 * the request that started it: the user can change page, reload, or watch it from the Dock and
 * the chat page at once. Each run keeps:
 *  - an append-only event log with a per-run `seq`, which any number of subscribers replay from
 *    any point (`?after=N`) and then follow live;
 *  - an AbortController — Stop aborts the model call and every tool (ctx.signal);
 *  - the confirms waiting on the user (10 minutes unanswered = declined), and the choice cards
 *    (10 minutes unanswered = nothing chosen);
 *  - the conversation it writes: the server is the conversation's single writer (./conversation.ts).
 *
 * The registry lives on globalThis because Next.js evaluates this module once per route bundle:
 * POST /api/ai/runs and GET …/events must see the same runs. It is mirrored to the PGlite table
 * `chat_runs` (bounded: content deltas never go there — the text is in the saved conversation) so a
 * finished run can still be replayed after it leaves memory, and so the first use of the registry
 * in a new process can mark what the last process left `running`/`waiting` as `interrupted`, and
 * fix the conversation's assistant stub to say so, its text kept (./recovery.ts).
 *
 * Runs started by the legacy POST /api/ai/chat (X Master, older clients) are not saved and not
 * listed: their caller saves its own thread, holds the stream, and stops the run by disconnecting.
 * One that asked for cards (`interactive`, X Master's chat) stops at a confirm like any other run
 * and is answered through the same POST …/confirm; one that did not can never spend.
 *
 * Deleting the chat a run is writing stops the run: its next save finds the row gone (or
 * ./forget.ts marked it), so it writes nothing more and is cancelled — it never brings the chat
 * back or keeps spending for a conversation the user threw away.
 *
 * Server-only.
 */

import { randomUUID } from "node:crypto";
import { pg } from "@/lib/db/pg";
import { findHistoryEntry } from "@/lib/history/store";
import { aiCapabilities } from "@/lib/ai/provider";
import type { ChatConversation, ChatRequestBody, ChatUiMessage } from "@/lib/ai/chat";
import {
  choiceFieldShown,
  choiceValuesShown,
  choiceTextMax,
  choiceValueValid,
  CUSTOM_COLORS_RE,
  isInAppHref,
  isTerminalRun,
  liveLine,
  PLAN_MAX_STEPS,
  SPEND_LABELS,
  type ChoiceFieldKind,
  type RunChoice,
  type RunChoiceField,
  type RunChoiceOption,
  type RunChoicePreview,
  type RunConfirm,
  type RunEvent,
  type RunEventBody,
  type RunPlan,
  type RunPlanStep,
  type RunStatus,
  type RunSummary,
  type RunSurface,
  type StartRunBody,
  type ToolReporter,
} from "./protocol";
import { BudgetClock, describeError, isAbortError, limits, runAgent } from "./loop";
import { earlierStepsMemory, historyForModel } from "./prompt";
import { resolveRunContext } from "./context";
import {
  isConversationDeleted,
  jsonSafe,
  loadConversation,
  reviveConversation,
  saveConversation,
  titleFrom,
  upsertMessage,
} from "./conversation";
import { cleanReferences } from "./validate";
import { TurnRecorder } from "./turn";
import { liveRunFor, RUNS_STATE_KEY, runsSlot, type RunsSlot } from "./live";
import { ensureRecovered } from "./recovery";
import { resumeFrom, ResumeRefused, type ResumeContext } from "./resume";
import type { AgentInput, RunTap } from "./types";
import { resolveMessageAttachments } from "@/lib/ai/attachments/store";
import { withAttachmentNotes } from "@/lib/ai/attachments/turn";
import { cleanPageContext, pageContextSummary } from "@/lib/ai/attachments/pageContext";
import { savedPicture } from "@/lib/pictures/saved";

/** A finished run stays in memory this long for late subscribers; then the stored copy serves. */
const RETAIN_MS = 5 * 60_000;
const LEGACY_RETAIN_MS = 30_000;
/** chat_runs is rewritten at most this often while a run works. */
const MIRROR_EVERY_MS = 1000;
/** While the answer streams, the conversation is saved at most this often (a crash keeps the text). */
const CONTENT_SAVE_EVERY_MS = 4000;
/** The stored event log keeps the latest progress lines only, and stays under this many events. */
const STORED_STATUS_EVENTS = 20;
const STORED_EVENTS_MAX = 400;
/** The user's message is capped well above the composer's own limit. */
export const MAX_MESSAGE_CHARS = 20_000;

export type RunListener = (event: RunEvent) => void;
export type TapListener = (tap: RunTap) => void;

interface PendingConfirm {
  confirm: RunConfirm;
  resolve(approved: boolean): void;
}

interface PendingChoice {
  choice: RunChoice;
  /** null: nobody chose (Cancel, timeout, Stop, the run ended). */
  resolve(values: Record<string, string> | null): void;
}

export interface LiveRun {
  id: string;
  conversationId: string;
  scope: string;
  /** The property label it is about (for the row and the conversation). */
  property: string | null;
  surface: RunSurface;
  model?: string;
  status: RunStatus;
  error?: string;
  events: RunEvent[];
  seq: number;
  listeners: Set<RunListener>;
  taps: Set<TapListener>;
  controller: AbortController;
  confirms: Map<string, PendingConfirm>;
  /** Choice cards waiting on the user (template, colours, brand…). */
  choices: Map<string, PendingChoice>;
  startedAt: number;
  updatedAt: number;
  /** Saves the conversation and mirrors to chat_runs; listed by GET ?active=1. */
  persist: boolean;
  /** Started by POST /api/ai/chat (the 0.4 stream): not saved, not listed, short retention. */
  legacy: boolean;
  /**
   * Somebody can answer a confirm card: every run started by POST /api/ai/runs, and a legacy one
   * whose caller asked for cards (`interactive`: X Master's chat). False: every spend is refused as
   * "could not ask", without waiting.
   */
  canAsk: boolean;
  /** Confirms, choice cards and long tools in progress — the run reads `waiting` while any is. */
  waiting: number;
  clock: BudgetClock;
  recorder: TurnRecorder;
  /** Set once the terminal event went out; nothing is emitted after it. */
  closed: boolean;
  /** Settles when the run has saved and emitted its terminal event. */
  finished: Promise<void>;
  // the conversation it writes
  conversation: ChatConversation | null;
  assistantId: string;
  assistantCreatedAt: string;
  mirrorTimer?: ReturnType<typeof setTimeout>;
  /** Something other than streamed text happened since the last mirror: rewrite the event log. */
  mirrorFull: boolean;
  mirrorChain: Promise<void>;
  contentTimer?: ReturnType<typeof setTimeout>;
  /** The run's first save of the conversation went through: later saves need the row to still be there. */
  savedOnce: boolean;
}

const state = (): RunsSlot<LiveRun> => runsSlot<LiveRun>();

/** Tests only: forget every run in memory, as a new process would. */
export function resetRunsForTests(): void {
  if (process.env.NODE_ENV === "production") throw new Error("resetRunsForTests is not available in production");
  delete (globalThis as { [RUNS_STATE_KEY]?: RunsSlot })[RUNS_STATE_KEY];
}

export { ensureRecovered };

const nowIso = () => new Date().toISOString();
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** A conversation already has a run working on it — the caller should attach to that one. */
export class RunConflictError extends Error {
  constructor(readonly runId: string | null) {
    super("run_active");
    this.name = "RunConflictError";
  }
}

/** X Master's chat already has a reply being written. The page shows this, and puts the question back in its box. */
const X_CHAT_BUSY = "A reply is already being written in this conversation, in another window. Send this again once it ends.";

/* ───────────────────────────── stored copy (chat_runs) ───────────────────────────── */

/**
 * The event log as chat_runs keeps it: no content deltas (the text is in the saved conversation),
 * only the latest progress lines, a step only in its newest state (its "running" event says
 * nothing once its end is there), and a hard cap — the start and the end of a very long log are
 * what a replay needs.
 */
export function compactForStorage(events: readonly RunEvent[]): RunEvent[] {
  const statusSeqs = events.filter((e) => e.type === "status").map((e) => e.seq);
  const keepStatusFrom = statusSeqs.length > STORED_STATUS_EVENTS ? statusSeqs[statusSeqs.length - STORED_STATUS_EVENTS] : 0;
  const lastOfStep = new Map<string, number>();
  for (const e of events) if (e.type === "step") lastOfStep.set(e.step.id, e.seq);
  const kept = events.filter(
    (e) =>
      e.type !== "content" &&
      (e.type !== "status" || e.seq >= keepStatusFrom) &&
      (e.type !== "step" || lastOfStep.get(e.step.id) === e.seq),
  );
  if (kept.length <= STORED_EVENTS_MAX) return kept;
  return [...kept.slice(0, 50), ...kept.slice(kept.length - (STORED_EVENTS_MAX - 50))];
}

async function insertRow(run: LiveRun): Promise<void> {
  const db = await pg();
  if (!db) return;
  await db
    .query(
      `INSERT INTO chat_runs (id, conversation_id, scope, property, surface, status, model, events, last_seq, started_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,now()) ON CONFLICT (id) DO NOTHING`,
      [
        run.id,
        run.conversationId,
        run.scope,
        run.property,
        run.surface,
        run.status,
        run.model ?? null,
        JSON.stringify(jsonSafe(compactForStorage(run.events))),
        run.seq,
        new Date(run.startedAt).toISOString(),
      ],
    )
    .catch((err) => console.error("[ai/runs] could not record the run:", (err as Error).message));
}

/**
 * Write the run's row. `light`: only last_seq moved (streamed text, which is never stored), so the
 * event log is not rewritten — a long answer used to rewrite the whole JSON every second.
 */
function mirror(run: LiveRun, opts: { light?: boolean } = {}): Promise<void> {
  if (!run.persist) return Promise.resolve();
  if (run.mirrorTimer) {
    clearTimeout(run.mirrorTimer);
    run.mirrorTimer = undefined;
  }
  const light = !!opts.light && !run.mirrorFull;
  if (!light) run.mirrorFull = false;
  run.mirrorChain = run.mirrorChain.then(async () => {
    const db = await pg();
    if (!db) return;
    await (
      light
        ? db.query(`UPDATE chat_runs SET last_seq=$2, updated_at=now() WHERE id=$1`, [run.id, run.seq])
        : db.query(
            `UPDATE chat_runs SET status=$2, model=$3, events=$4::jsonb, last_seq=$5, error=$6, updated_at=now() WHERE id=$1`,
            [run.id, run.status, run.model ?? null, JSON.stringify(jsonSafe(compactForStorage(run.events))), run.seq, run.error ?? null],
          )
    ).catch((err) => console.error("[ai/runs] could not update the run:", (err as Error).message));
  });
  return run.mirrorChain;
}

function scheduleMirror(run: LiveRun, full: boolean): void {
  if (!run.persist) return;
  if (full) run.mirrorFull = true;
  if (run.mirrorTimer) return;
  run.mirrorTimer = setTimeout(() => {
    run.mirrorTimer = undefined;
    void mirror(run, { light: true });
  }, MIRROR_EVERY_MS);
  run.mirrorTimer.unref?.();
}

interface StoredRunRow {
  id: string;
  conversation_id: string;
  surface: string;
  status: string;
  events: unknown;
  last_seq: number;
  started_at: unknown;
  updated_at: unknown;
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v ?? ""));

async function loadRow(runId: string): Promise<StoredRunRow | null> {
  const db = await pg();
  if (!db) return null;
  const { rows } = await db
    .query<StoredRunRow>(
      "SELECT id, conversation_id, surface, status, events, last_seq, started_at, updated_at FROM chat_runs WHERE id = $1",
      [runId],
    )
    .catch(() => ({ rows: [] as StoredRunRow[] }));
  return rows[0] ?? null;
}

/* ───────────────────────────── the saved conversation ───────────────────────────── */

/** The conversation as the run would save it now: earlier messages, the user's, this turn's. */
function snapshot(run: LiveRun, opts: { final?: boolean } = {}): ChatConversation | null {
  if (!run.conversation) return null;
  const message: ChatUiMessage = run.recorder.message({
    id: run.assistantId,
    runId: run.id,
    createdAt: run.assistantCreatedAt,
    model: run.model,
    durationMs: opts.final ? Date.now() - run.startedAt : undefined,
    final: opts.final,
  });
  return {
    ...run.conversation,
    model: run.model ?? run.conversation.model,
    messages: upsertMessage(run.conversation.messages, message),
    updatedAt: nowIso(),
  };
}

function saveNow(run: LiveRun, opts: { final?: boolean } = {}): Promise<boolean> {
  const conv = snapshot(run, opts);
  if (!conv || !run.persist) return Promise.resolve(true);
  if (run.contentTimer && opts.final) {
    clearTimeout(run.contentTimer);
    run.contentTimer = undefined;
  }
  if (isConversationDeleted(run.conversationId)) {
    conversationDeleted(run);
    return Promise.resolve(false);
  }
  run.conversation = { ...conv, messages: conv.messages };
  return saveConversation(conv, run.scope, { ...opts, mustExist: run.savedOnce }).then((ok) => {
    if (ok) run.savedOnce = true;
    else if (isConversationDeleted(run.conversationId)) conversationDeleted(run);
    return ok;
  });
}

/**
 * The user deleted the chat this run writes: stop it (Stop's own path — the model call and the
 * tools end, nothing more is spent), and drop its stored copy with the chat.
 */
function conversationDeleted(run: LiveRun): void {
  if (!run.controller.signal.aborted) run.controller.abort();
  void pg()
    .then((db) => db?.query("DELETE FROM chat_runs WHERE conversation_id = $1", [run.conversationId]))
    .catch(() => undefined);
}

function scheduleContentSave(run: LiveRun): void {
  if (!run.persist || run.contentTimer) return;
  run.contentTimer = setTimeout(() => {
    run.contentTimer = undefined;
    if (!run.closed) void saveNow(run);
  }, CONTENT_SAVE_EVERY_MS);
  run.contentTimer.unref?.();
}

/* ───────────────────────────── events ───────────────────────────── */

function emit(run: LiveRun, body: RunEventBody): RunEvent | null {
  if (run.closed) return null;
  const event = { ...body, seq: ++run.seq, at: nowIso() } as RunEvent;
  run.events.push(event);
  run.updatedAt = Date.now();
  if (event.type === "run") run.status = event.status;
  run.recorder.apply(event);
  for (const listener of [...run.listeners]) {
    try {
      listener(event);
    } catch {
      /* a subscriber's failure is its own */
    }
  }
  if (run.persist && !isTerminalRun(run.status)) {
    if (event.type === "content") scheduleContentSave(run);
    // After each step, on a confirm or a choice card (and its answer: a long tool's run stays
    // `waiting` after it, so no run event would save it), and on waiting/running: the saved turn
    // shows where it is.
    else if (
      (event.type === "step" && event.step.status !== "running") ||
      event.type === "confirm" ||
      event.type === "choice" ||
      event.type === "chosen" ||
      event.type === "plan" ||
      event.type === "run"
    ) {
      void saveNow(run);
    }
    // Content too: the stored copy drops the deltas but must keep last_seq close to the live one,
    // or the `interrupted` event written after a crash would carry a seq a client already passed.
    // For text alone that is a last_seq update, not a rewrite of the log.
    scheduleMirror(run, event.type !== "content");
  }
  return event;
}

function tap(run: LiveRun, t: RunTap): void {
  if (run.closed) return;
  run.recorder.tap(t);
  for (const listener of [...run.taps]) {
    try {
      listener(t);
    } catch {
      /* ignore */
    }
  }
}

function setWaiting(run: LiveRun, delta: 1 | -1): void {
  run.waiting = Math.max(0, run.waiting + delta);
  const next: RunStatus = run.waiting > 0 ? "waiting" : "running";
  if (!run.closed && !run.controller.signal.aborted && run.status !== next && !isTerminalRun(run.status)) {
    emit(run, { type: "run", status: next, conversationId: run.conversationId });
  }
}

/* ───────────────────────────── confirms ───────────────────────────── */

/**
 * A tool wants to spend. The run shows a confirm card and waits — every time, for every kind of
 * spend: nothing (no setting, no earlier answer) approves one without the user. Unanswered for
 * 10 minutes it counts as declined; Stop declines it too. A run nobody can answer (a legacy stream
 * that did not ask for cards) is refused at once. Time spent waiting is not part of the run's
 * budget.
 */
async function requestConfirm(run: LiveRun, ask: Omit<RunConfirm, "id">): Promise<boolean> {
  const signal = run.controller.signal;
  if (signal.aborted || run.closed || !run.canAsk) return false;

  const confirm: RunConfirm = {
    id: `cf_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
    title: clip(String(ask.title ?? "Spend credits"), 200),
    detail: clip(String(ask.detail ?? ""), 600),
    spend: ask.spend,
    tool: ask.tool,
  };
  run.clock.pause();
  emit(run, { type: "confirm", confirm });
  setWaiting(run, 1);
  try {
    const approved = await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (value: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        run.confirms.delete(confirm.id);
        resolve(value);
      };
      const timer = setTimeout(() => finish(false), limits().confirmTimeoutMs);
      timer.unref?.();
      const onAbort = () => finish(false);
      signal.addEventListener("abort", onAbort, { once: true });
      run.confirms.set(confirm.id, { confirm, resolve: finish });
    });
    emit(run, { type: "confirmed", confirmId: confirm.id, approved });
    return approved;
  } finally {
    setWaiting(run, -1);
    run.clock.resume();
  }
}

/* ───────────────────────────── choices ───────────────────────────── */

/** Caps on a choice card, whatever a tool asks for (protocol.ts RunChoice / RunChoiceField). */
const CHOICE_MAX_FIELDS = 6;
const CHOICE_MAX_OPTIONS = 60;
const CHOICE_MAX_COLORS = 5;
const CHOICE_KINDS: readonly ChoiceFieldKind[] = ["gallery", "palette", "brand", "single", "text"];
const FIELD_KEY_RE = /^[a-z_]{1,32}$/;
const OPTION_ID_RE = /^[A-Za-z0-9 _.:@/+-]{1,120}$/;
const HEX_RE = /^#[0-9a-f]{6}$/i;
/** A path on this app, for a link: no other host, no scheme, nothing odd in it. Never use it for a picture (savedPicture). */
const SAME_ORIGIN_PATH_RE = /^\/(?![/\\])[^\s"'<>\\]{0,499}$/;
/** The document an approval card shows (protocol.ts RunChoicePreview). */
const PREVIEW_MAX = 20_000;
/** The primary button's words: a label, not a sentence. */
const SUBMIT_LABEL_MAX = 40;

const colorsOf = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((c): c is string => typeof c === "string" && HEX_RE.test(c)).map((c) => c.toLowerCase()).slice(0, CHOICE_MAX_COLORS)
    : [];

/** A button's words, or undefined when there are none worth showing. */
const submitLabelOf = (value: unknown): string | undefined => {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  return text ? clip(text, SUBMIT_LABEL_MAX) : undefined;
};

/**
 * The document a card shows, or undefined. Its Markdown is cut, not clipped with an ellipsis: an
 * editable preview is the starting text of its field, and an added "…" would read as the user's
 * edit. The link only to a page of this app (the surfaces navigate in place).
 */
function cleanPreview(raw: unknown): RunChoicePreview | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const p = raw as Partial<RunChoicePreview>;
  const markdown = typeof p.markdown === "string" ? p.markdown.slice(0, PREVIEW_MAX) : "";
  if (!markdown.trim()) return undefined;
  const title = typeof p.title === "string" ? p.title.replace(/\s+/g, " ").trim() : "";
  const href = typeof p.href === "string" && isInAppHref(p.href) && SAME_ORIGIN_PATH_RE.test(p.href) ? p.href : undefined;
  return { ...(title ? { title: clip(title, 200) } : {}), markdown, ...(href ? { href } : {}) };
}

/**
 * A choice card as the user may be shown it: strings clipped as a confirm's are, at most 6 fields
 * of at most 60 options, option ids and field keys in their documented shape (others dropped, no
 * repeats), images only from this app, colours only as #rrggbb, and a default that is one of the
 * field's own answers (else its first option). A field left with no options is dropped — except a
 * text field, which has none: its default is its starting text, cut to its limit. A `showWhen` must
 * name an EARLIER field and one of that field's options, else it is dropped (the field always
 * shows); `editsPreview` only on a text field of a card with a preview, at most one per card (the
 * field then starts from the preview's text). A preview's link only to a page of this app, button
 * words at most 40 characters, and `spend` only a kind the confirm card can name. The tool is our
 * own code; this keeps a mistake in one from reaching the card, or the route's checks.
 */
export function cleanChoice(ask: Omit<RunChoice, "id">): Omit<RunChoice, "id"> {
  const keys = new Set<string>();
  const fields: RunChoiceField[] = [];
  const preview = cleanPreview(ask.preview);
  let editsPreview = false;
  for (const raw of Array.isArray(ask.fields) ? ask.fields : []) {
    if (fields.length >= CHOICE_MAX_FIELDS) break;
    const key = typeof raw?.key === "string" ? raw.key : "";
    if (!FIELD_KEY_RE.test(key) || keys.has(key)) continue;
    const kind: ChoiceFieldKind = CHOICE_KINDS.includes(raw.kind) ? raw.kind : "single";
    const label = clip(String(raw.label ?? key), 120);
    const hint = raw.hint ? { hint: clip(String(raw.hint), 200) } : {};
    // Only on an earlier field, and only on an answer that field can give.
    const when = raw.showWhen;
    const on = when && typeof when === "object" ? fields.find((f) => f.key === when.field) : undefined;
    const showWhen =
      on && typeof when?.equals === "string" && on.options.some((o) => o.id === when.equals)
        ? { showWhen: { field: on.key, equals: when.equals } }
        : {};
    if (kind === "text") {
      const editable: boolean = !!raw.editsPreview && !!preview && !editsPreview;
      const field: RunChoiceField = {
        key,
        label,
        kind,
        options: [],
        default: "",
        ...hint,
        ...showWhen,
        ...(raw.multiline || editable ? { multiline: true } : {}),
        // The editable preview takes the whole document, whatever the tool asked.
        ...(editable
          ? { maxLength: PREVIEW_MAX }
          : Number.isFinite(raw.maxLength)
            ? { maxLength: choiceTextMax({ maxLength: Math.floor(Number(raw.maxLength)) } as RunChoiceField) }
            : {}),
        ...(typeof raw.placeholder === "string" && raw.placeholder.trim() ? { placeholder: clip(raw.placeholder.replace(/\s+/g, " ").trim(), 200) } : {}),
        ...(editable ? { editsPreview: true } : {}),
      };
      const start = editable ? preview!.markdown : typeof raw.default === "string" ? raw.default : "";
      field.default = start.slice(0, choiceTextMax(field));
      editsPreview ||= editable;
      keys.add(key);
      fields.push(field);
      continue;
    }
    const ids = new Set<string>();
    const options: RunChoiceOption[] = [];
    for (const o of Array.isArray(raw.options) ? raw.options : []) {
      if (options.length >= CHOICE_MAX_OPTIONS) break;
      const id = typeof o?.id === "string" ? o.id : "";
      if (!OPTION_ID_RE.test(id) || ids.has(id)) continue;
      ids.add(id);
      const colors = colorsOf(o.colors);
      // Only a saved file or a picture that comes with the app, as the browser will read the address. Any other
      // path could be one that runs something ("/api/cron", "/./api/cron").
      const imageUrl = typeof o.imageUrl === "string" ? (savedPicture(o.imageUrl) ?? undefined) : undefined;
      const colorsFrom = typeof o.colorsFrom === "string" && FIELD_KEY_RE.test(o.colorsFrom) && o.colorsFrom !== key ? o.colorsFrom : undefined;
      const submitLabel = submitLabelOf(o.submitLabel);
      options.push({
        id,
        label: clip(String(o.label ?? id), 120),
        ...(o.detail ? { detail: clip(String(o.detail), 300) } : {}),
        ...(imageUrl ? { imageUrl } : {}),
        ...(colors.length ? { colors } : {}),
        ...(colorsFrom ? { colorsFrom } : {}),
        ...(submitLabel ? { submitLabel } : {}),
      });
    }
    if (!options.length) continue;
    keys.add(key);
    const field: RunChoiceField = {
      key,
      label,
      kind,
      options,
      default: options[0].id,
      ...(kind === "palette" && raw.allowCustom ? { allowCustom: true } : {}),
      ...hint,
      ...showWhen,
    };
    if (choiceValueValid(field, raw.default)) field.default = CUSTOM_COLORS_RE.test(raw.default) ? raw.default.toLowerCase() : raw.default;
    fields.push(field);
  }
  // A swatch can only follow a field that is on the card.
  for (const f of fields) {
    for (const o of f.options) if (o.colorsFrom && !keys.has(o.colorsFrom)) delete o.colorsFrom;
  }
  const submitLabel = submitLabelOf(ask.submitLabel);
  // The card doubles as that spend's approval, so it must name a cost the confirm card can word.
  const spend = typeof ask.spend === "string" && Object.hasOwn(SPEND_LABELS, ask.spend) ? ask.spend : undefined;
  return {
    tool: ask.tool,
    title: clip(String(ask.title ?? "Choose before I go on"), 200),
    ...(ask.detail ? { detail: clip(String(ask.detail), 600) } : {}),
    fields,
    ...(preview ? { preview } : {}),
    ...(submitLabel ? { submitLabel } : {}),
    ...(spend ? { spend } : {}),
  };
}


/**
 * A tool wants the user to choose before it goes on (a carousel's template, colours, brand). The
 * run shows the card and waits; unanswered for 10 minutes (60 for an approval card, one with a
 * preview), or on Stop, or when the user presses
 * Cancel, it resolves null and the tool does not go on. No setting answers it, and a run nobody can
 * answer gets no `choose` at all (reporterFor), so kit.askChoice takes the defaults there. The wait
 * is not part of the run's budget.
 */
async function requestChoice(run: LiveRun, ask: Omit<RunChoice, "id">): Promise<Record<string, string> | null> {
  const signal = run.controller.signal;
  if (signal.aborted || run.closed || !run.canAsk) return null;
  const clean = cleanChoice(ask);
  // Nothing left to ask: every field keeps its default (kit.askChoice fills them in).
  if (!clean.fields.length) return {};

  const choice: RunChoice = { id: `ch_${randomUUID().replace(/-/g, "").slice(0, 16)}`, ...clean };
  run.clock.pause();
  emit(run, { type: "choice", choice });
  setWaiting(run, 1);
  try {
    const values = await new Promise<Record<string, string> | null>((resolve) => {
      let settled = false;
      const finish = (value: Record<string, string> | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        run.choices.delete(choice.id);
        resolve(value);
      };
      const timer = setTimeout(() => finish(null), choice.preview ? limits().approvalTimeoutMs : limits().choiceTimeoutMs);
      timer.unref?.();
      const onAbort = () => finish(null);
      signal.addEventListener("abort", onAbort, { once: true });
      run.choices.set(choice.id, { choice, resolve: finish });
    });
    emit(run, { type: "chosen", choiceId: choice.id, values });
    return values;
  } finally {
    setWaiting(run, -1);
    run.clock.resume();
  }
}

/* ───────────────────────────── plans ───────────────────────────── */

const PLAN_TOOL_RE = /^[a-z0-9_]{1,64}$/;

/**
 * A plan as the user may be shown it and the turn keeps it: 1–12 steps, each a one-line title
 * (at most 120 characters), a tool name only in a tool's shape, and a cost only one the confirm
 * card can word (else "free"); the estimate one line of at most 80. Null when no step is left.
 * The tool is our own code (plan_steps); this keeps a mistake in it from reaching the card or the
 * saved turn, as cleanChoice does for choice cards.
 */
export function cleanPlan(p: Omit<RunPlan, "id" | "approvedAt">, approvedAt = nowIso()): RunPlan | null {
  const steps: RunPlanStep[] = [];
  for (const raw of Array.isArray(p?.steps) ? p.steps : []) {
    if (steps.length >= PLAN_MAX_STEPS) break;
    const title = typeof raw?.title === "string" ? raw.title.replace(/\s+/g, " ").trim() : "";
    if (!title) continue;
    const tool = typeof raw.tool === "string" && PLAN_TOOL_RE.test(raw.tool) ? raw.tool : undefined;
    const spends = typeof raw.spends === "string" && Object.hasOwn(SPEND_LABELS, raw.spends) ? raw.spends : "free";
    steps.push({ title: clip(title, 120), ...(tool ? { tool } : {}), spends });
  }
  if (!steps.length) return null;
  const estimate = typeof p.estimate === "string" ? p.estimate.replace(/\s+/g, " ").trim() : "";
  return { id: `pl_${randomUUID().replace(/-/g, "").slice(0, 16)}`, steps, ...(estimate ? { estimate: clip(estimate, 80) } : {}), approvedAt };
}

function reporterFor(run: LiveRun, tool: string): ToolReporter {
  const live = () => !run.closed && !run.controller.signal.aborted;
  return {
    status(text, done, total) {
      if (!live()) return;
      emit(run, {
        type: "status",
        text: clip(String(text ?? ""), 200),
        ...(Number.isFinite(done) ? { done } : {}),
        ...(Number.isFinite(total) ? { total } : {}),
      });
    },
    artifact(a) {
      if (run.closed) return;
      emit(run, { type: "artifact", artifact: { ...a, id: a.id || `art_${randomUUID().replace(/-/g, "").slice(0, 12)}` } });
    },
    confirm(c) {
      return requestConfirm(run, { ...c, tool });
    },
    canAsk: run.canAsk,
    // Only where somebody can answer the card: AI chat, the Dock, and an interactive legacy run (X
    // Master's chat, which gets the events through lib/ai/agent/legacy.ts and answers on POST
    // …/choice). Anywhere else there is no `choose`, and kit.askChoice goes on with the defaults.
    ...(run.canAsk ? { choose: (c: Omit<RunChoice, "id" | "tool">) => requestChoice(run, { ...c, tool }) } : {}),
    plan(p) {
      if (!live()) return;
      const plan = cleanPlan(p);
      if (plan) emit(run, { type: "plan", plan });
    },
  };
}

/* ───────────────────────────── running ───────────────────────────── */

interface Launch {
  conversationId: string;
  surface: RunSurface;
  scope: string;
  property: string | null;
  persist: boolean;
  legacy: boolean;
  /** Somebody can answer a confirm card (LiveRun.canAsk). */
  canAsk: boolean;
  model?: string;
  input: Omit<AgentInput, "runId">;
  /** The conversation before this turn (persisted runs), with the user's message to add. */
  conversation: ChatConversation | null;
  userMessage: ChatUiMessage | null;
  onEvent?: RunListener;
  onTap?: TapListener;
  /** Told the run's id before its first event, so a caller can name the run in what it forwards. */
  onStart?: (runId: string) => void;
}

async function launch(l: Launch): Promise<LiveRun> {
  const id = `run_${randomUUID().replace(/-/g, "")}`;
  const run: LiveRun = {
    id,
    conversationId: l.conversationId,
    scope: l.scope,
    property: l.property,
    surface: l.surface,
    model: l.model,
    status: "running",
    events: [],
    seq: 0,
    listeners: new Set(l.onEvent ? [l.onEvent] : []),
    taps: new Set(l.onTap ? [l.onTap] : []),
    controller: new AbortController(),
    confirms: new Map(),
    choices: new Map(),
    startedAt: Date.now(),
    updatedAt: Date.now(),
    persist: l.persist,
    legacy: l.legacy,
    canAsk: l.canAsk,
    waiting: 0,
    clock: new BudgetClock(),
    recorder: new TurnRecorder(),
    closed: false,
    finished: Promise.resolve(),
    conversation: null,
    assistantId: `a_${id.slice(4, 20)}`,
    assistantCreatedAt: nowIso(),
    mirrorChain: Promise.resolve(),
    mirrorFull: true,
    savedOnce: false,
  };
  state().runs.set(id, run);
  l.onStart?.(id);
  emit(run, { type: "run", status: "running", conversationId: l.conversationId, ...(l.model ? { model: l.model } : {}) });

  if (l.persist && l.conversation && l.userMessage) {
    run.conversation = { ...l.conversation, messages: upsertMessage(l.conversation.messages, l.userMessage) };
    // The user's message and a "working" stub are saved before anything else happens, so a
    // reload a moment later already shows the turn.
    await Promise.all([saveNow(run), insertRow(run)]);
  }
  run.finished = execute(run, { ...l.input, runId: id });
  return run;
}

async function execute(run: LiveRun, input: AgentInput): Promise<void> {
  let status: RunStatus = "done";
  try {
    const result = await runAgent(input, (body) => void emit(run, body), run.controller.signal, {
      reporter: (_stepId, tool) => reporterFor(run, tool),
      tap: (t) => tap(run, t),
      clock: run.clock,
      longTool: (on) => setWaiting(run, on ? 1 : -1),
    });
    if (result.engineNote) run.recorder.engineNote = result.engineNote;
    if (result.model && !run.model) run.model = result.model;
    if (result.usage) emit(run, { type: "usage", usage: result.usage });
    if (run.controller.signal.aborted) status = "cancelled";
  } catch (err) {
    if (run.controller.signal.aborted || isAbortError(err)) status = "cancelled";
    else {
      const { code, message } = describeError(err);
      run.error = message;
      emit(run, { type: "error", code, message });
      status = "error";
    }
  }
  try {
    for (const pending of [...run.confirms.values()]) pending.resolve(false);
    for (const pending of [...run.choices.values()]) pending.resolve(null);
    for (const step of run.recorder.closeOpenSteps(nowIso(), status === "cancelled" ? "Stopped" : "Did not finish")) {
      emit(run, { type: "step", step });
    }
    // The saved turn carries its final status before the terminal event goes out, so a surface
    // that reloads the conversation on that event reads the finished version.
    run.recorder.status = status;
    if (run.persist) await saveNow(run, { final: true });
  } finally {
    emit(run, { type: "run", status, conversationId: run.conversationId, ...(run.model ? { model: run.model } : {}) });
    run.closed = true;
    run.listeners.clear();
    run.taps.clear();
    if (run.contentTimer) clearTimeout(run.contentTimer);
    await mirror(run);
    const t = setTimeout(() => {
      if (state().runs.get(run.id) === run) state().runs.delete(run.id);
    }, run.legacy ? LEGACY_RETAIN_MS : RETAIN_MS);
    t.unref?.();
  }
}

/* ───────────────────────────── public API ───────────────────────────── */

const toolsFrom = (tools: StartRunBody["tools"]) => ({
  agent: tools !== "plain",
  noTools: tools === "plain",
  toolNames: Array.isArray(tools) ? tools.filter((t): t is string => typeof t === "string" && /^[a-z0-9_]{1,64}$/.test(t)).slice(0, 30) : [],
});

/** The picker's model, when it belongs to the source that will answer; else the Settings default. */
async function modelFor(choice: StartRunBody["model"]): Promise<string | undefined> {
  // The route refuses other shapes; this is the backstop for in-process callers.
  const model = typeof choice?.model === "string" ? choice.model.trim() : "";
  if (!model) return undefined;
  if (typeof choice?.provider !== "string" || !choice.provider) return model.slice(0, 200);
  const { provider } = await aiCapabilities();
  return choice.provider === provider ? model.slice(0, 200) : undefined;
}


/**
 * POST /api/ai/runs: start a turn. Throws RunConflictError when the conversation already has a
 * run working (the caller attaches to that one instead of starting a second writer).
 */
export async function startRun(
  body: StartRunBody,
  opts: {
    /**
     * The header picker's selection as this request's `rn_property` cookie carries it (lib/brain/active):
     * a NEW conversation whose message named no property — sent before the picker had loaded — is
     * filed with it, when it is one of the user's properties, instead of in General.
     */
    selectedProperty?: string | null;
  } = {},
): Promise<LiveRun> {
  await ensureRecovered();
  const s = state();
  const conversationId = body.conversationId || randomUUID();
  const busy = liveRunFor(conversationId);
  if (busy || s.reserved.has(conversationId)) throw new RunConflictError(busy?.id ?? null);
  s.reserved.add(conversationId);
  try {
    const message = String(body.message?.content ?? "").slice(0, MAX_MESSAGE_CHARS);
    const references = cleanReferences(body.message?.references);
    // Files are read from THIS conversation's upload folder only — an id uploaded to another
    // chat is not there, and the run refuses the message (AttachmentError) before anything starts.
    const attachments = await resolveMessageAttachments(conversationId, body.message?.attachments);
    const pageContext = cleanPageContext(body.message?.pageContext);
    // The user is writing to this conversation: a chat deleted earlier in this process starts
    // afresh under its id (the run that was writing it has ended — it would conflict above).
    reviveConversation(conversationId);
    const surface = body.surface;
    const saved = body.conversationId ? await loadConversation(conversationId) : null;
    // "Continue where it stopped": read from the saved turn, never from the request (./resume.ts).
    let resume: ResumeContext | undefined;
    if (body.resume) {
      const runId = typeof body.resume.runId === "string" ? body.resume.runId : "";
      const found = saved ? resumeFrom(saved.conversation.messages, runId) : ({ refused: "not_found" } as const);
      if ("refused" in found) throw new ResumeRefused(found.refused);
      resume = found;
    }
    const xChat = !!body.kbProperty?.startsWith("x:@") && !body.property;
    // X Master keeps its threads itself (x_chats); every other surface's conversation is ours.
    const persist = !xChat && surface !== "xmaster";
    const ctx = await resolveRunContext({
      property: body.property ?? null,
      propertyLabel: body.propertyLabel ?? null,
      kbProperty: body.kbProperty ?? null,
      pinnedScope: saved ? saved.scope : null,
      pinnedProperty: saved?.conversation.property ?? null,
      selectedProperty: opts.selectedProperty ?? null,
    });
    const earlier = saved?.conversation.messages ?? [];
    const model = await modelFor(body.model);
    const createdAt = nowIso();
    const conversation: ChatConversation = saved?.conversation ?? {
      id: conversationId,
      title: titleFrom(message || attachments.map((a) => a.name).join(", ")),
      messages: [],
      ...(model ? { model } : {}),
      property: ctx.propertyLabel,
      createdAt,
      updatedAt: createdAt,
    };
    const userMessage: ChatUiMessage = {
      id: `u_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      role: "user",
      content: message,
      ...(references.length ? { references } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(pageContext ? { pageContext: pageContextSummary(pageContext) } : {}),
      createdAt,
    };
    return await launch({
      conversationId,
      surface,
      scope: ctx.scope,
      property: ctx.propertyLabel,
      persist,
      legacy: false,
      canAsk: true,
      model,
      conversation: persist ? conversation : null,
      userMessage: persist ? userMessage : null,
      input: {
        conversationId,
        surface,
        // An earlier message's files and page are one line each, never resent (withAttachmentNotes).
        history: historyForModel(withAttachmentNotes(earlier)),
        earlierSteps: earlierStepsMemory(earlier),
        message,
        references,
        attachments,
        pageContext,
        model,
        systemPrompt: typeof body.systemPrompt === "string" ? body.systemPrompt.slice(0, 20_000) : undefined,
        ctx,
        useMemory: body.useMemory !== false,
        useKb: body.useKb === true,
        webSearch: body.webSearch === true,
        reasoning: body.reasoning === true,
        ...toolsFrom(body.tools),
        engineNoteShown: earlier.some((m) => !!m.engineNote),
        ...(resume ? { resume } : {}),
      },
    });
  } finally {
    s.reserved.delete(conversationId);
  }
}

/**
 * POST /api/ai/chat (legacy): the 0.4 request body as a run that is not saved and not listed. The
 * listeners are attached before the loop starts, so the caller misses nothing — taps included,
 * which are never replayed. `onStart` hears the run's id before its first event.
 *
 * `interactive: true` (X Master's chat) means the caller shows confirm cards and answers them
 * through POST /api/ai/runs/<id>/confirm, so a spend waits for the user as in AI chat. Without
 * it nobody can answer one: every spend is refused as "could not ask".
 *
 * Each X Master chat has one reply at a time, because the page can be open in two windows and both
 * replies would be paid for. liveRunFor can't see these runs, as they aren't saved. A second request is
 * refused (X_CHAT_BUSY) before anything starts.
 */
export async function startLegacyRun(
  body: ChatRequestBody,
  listeners: { onEvent: RunListener; onTap: TapListener; onStart?: (runId: string) => void },
): Promise<LiveRun> {
  await ensureRecovered();
  const messages = (Array.isArray(body.messages) ? body.messages : []).filter(
    (m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string",
  );
  let last = messages.length - 1;
  while (last >= 0 && messages[last].role !== "user") last--;
  const message = last >= 0 ? messages[last].content.slice(0, MAX_MESSAGE_CHARS) : "";
  // The 0.4 body is not validated by its route: anything that is not the expected shape is dropped.
  const text = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.trim() ? v.slice(0, max) : undefined);
  body = {
    ...body,
    conversationId: text(body.conversationId, 200),
    property: text(body.property, 500) ?? null,
    propertyLabel: text(body.propertyLabel, 500) ?? null,
    kbProperty: text(body.kbProperty, 500) ?? null,
    model: text(body.model, 200)?.trim(),
    systemPrompt: text(body.systemPrompt, 20_000),
  };
  const conversationId = body.conversationId || randomUUID();
  const xChat = !!body.kbProperty?.startsWith("x:@") && !body.property;
  // A chat is its profile and its id. The line break keeps it apart from any other conversation's id.
  const chat = xChat && body.conversationId ? `${body.kbProperty!.toLowerCase()}\n${conversationId}` : null;
  const { reserved } = state();
  // SAFETY: no `await` between this check and the line that reserves it, or two requests could both pass.
  if (chat && reserved.has(chat)) throw new Error(X_CHAT_BUSY);
  if (chat) reserved.add(chat);
  let run: LiveRun | undefined;
  try {
    // The conversation's pinned Brain, as the 0.4 route read it (the browser saved the thread).
    const prior = !xChat && body.conversationId ? await findHistoryEntry("chat", body.conversationId).catch(() => null) : null;
    const ctx = await resolveRunContext({
      property: body.property ?? null,
      propertyLabel: body.propertyLabel ?? null,
      kbProperty: body.kbProperty ?? null,
      pinnedScope: prior ? (prior.scope ?? "") : null,
    });
    const surface: RunSurface = xChat ? "xmaster" : "chat";
    run = await launch({
      conversationId,
      surface,
      scope: ctx.scope,
      property: ctx.propertyLabel,
      persist: false,
      legacy: true,
      canAsk: body.interactive === true,
      model: body.model || undefined,
      conversation: null,
      userMessage: null,
      onEvent: listeners.onEvent,
      onTap: listeners.onTap,
      onStart: listeners.onStart,
      input: {
        conversationId,
        surface,
        history: historyForModel(last >= 0 ? messages.slice(0, last) : messages),
        earlierSteps: "",
        message,
        references: cleanReferences(body.references),
        model: body.model || undefined,
        systemPrompt: body.systemPrompt,
        ctx,
        useMemory: body.useMemory !== false,
        useKb: !!body.useKb,
        webSearch: !!body.webSearch,
        reasoning: !!body.reasoning,
        agent: body.agent ?? true,
        noTools: !!body.noTools,
        toolNames: [],
        // A 0.4 client has no place for the engine note.
        engineNoteShown: true,
      },
    });
    return run;
  } finally {
    // Kept until the reply has ended, however it ends: finished, failed or stopped. If it couldn't start,
    // it's given back now. Looking for a live run instead could keep the chat for good, as one whose
    // launch failed part-way never ends.
    if (chat) {
      const release = () => void reserved.delete(chat);
      if (run) run.finished.then(release, release);
      else release();
    }
  }
}

export function getLiveRun(runId: string): LiveRun | null {
  return state().runs.get(runId) ?? null;
}

export function summaryOf(run: LiveRun): RunSummary {
  return {
    runId: run.id,
    conversationId: run.conversationId,
    surface: run.surface,
    status: run.status,
    startedAt: new Date(run.startedAt).toISOString(),
    updatedAt: new Date(run.updatedAt).toISOString(),
    lastSeq: run.seq,
    ...(isTerminalRun(run.status) ? {} : { statusText: liveLine(run.events) }),
    ...(!run.closed && (run.confirms.size > 0 || run.choices.size > 0) ? { needsAnswer: true } : {}),
  };
}

/** GET /api/ai/runs: live runs (optionally of one conversation); with `active`, unfinished only. */
export async function listRuns(opts: { active: boolean; conversationId?: string | null }): Promise<RunSummary[]> {
  await ensureRecovered();
  const live = [...state().runs.values()].filter(
    (r) => r.persist && (!opts.conversationId || r.conversationId === opts.conversationId),
  );
  const summaries = live.filter((r) => !opts.active || (!isTerminalRun(r.status) && !r.closed)).map(summaryOf);
  if (opts.active || !opts.conversationId) return summaries.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  // A conversation's recent runs: the ones in memory plus what chat_runs still has.
  const db = await pg();
  if (db) {
    const { rows } = await db
      .query<StoredRunRow>(
        "SELECT id, conversation_id, surface, status, events, last_seq, started_at, updated_at FROM chat_runs WHERE conversation_id = $1 ORDER BY started_at DESC LIMIT 20",
        [opts.conversationId],
      )
      .catch(() => ({ rows: [] as StoredRunRow[] }));
    for (const r of rows) {
      if (summaries.some((x) => x.runId === r.id)) continue;
      summaries.push({
        runId: r.id,
        conversationId: r.conversation_id,
        surface: r.surface as RunSurface,
        status: r.status as RunStatus,
        startedAt: iso(r.started_at),
        updatedAt: iso(r.updated_at),
        lastSeq: Number(r.last_seq) || 0,
      });
    }
  }
  return summaries.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)).slice(0, 20);
}

/** A run id as the registry mints them (`run_` + 32 hex). */
export const RUN_ID_RE = /^run_[A-Za-z0-9]{8,64}$/;

export type ReplaySource =
  | { kind: "live"; run: LiveRun }
  | { kind: "stored"; events: RunEvent[]; status: RunStatus; lastSeq: number; summary: RunSummary };

/** What GET …/events replays from: the live run, or the stored copy once it left memory. */
export async function openRun(runId: string): Promise<ReplaySource | null> {
  await ensureRecovered();
  const run = getLiveRun(runId);
  if (run) return { kind: "live", run };
  const row = await loadRow(runId);
  if (!row) return null;
  const events = Array.isArray(row.events) ? (row.events as RunEvent[]) : [];
  const status = row.status as RunStatus;
  const lastSeq = Number(row.last_seq) || 0;
  return {
    kind: "stored",
    events,
    status,
    lastSeq,
    summary: {
      runId: row.id,
      conversationId: row.conversation_id,
      surface: row.surface as RunSurface,
      status,
      startedAt: iso(row.started_at),
      updatedAt: iso(row.updated_at),
      lastSeq,
    },
  };
}

/**
 * Replay what came after `after` and follow the run live, without a gap or a repeat: the replay
 * is taken and the listener added in the same tick, and events are only ever emitted from other
 * ticks. When the run already ended, only the replay comes back (no listener is kept).
 */
export function follow(run: LiveRun, after: number, listener: RunListener): { replay: RunEvent[]; stop: () => void } {
  const replay = run.events.filter((e) => e.seq > after);
  if (run.closed) return { replay, stop: () => undefined };
  run.listeners.add(listener);
  return { replay, stop: () => run.listeners.delete(listener) };
}

/** DELETE /api/ai/runs/[runId]: Stop. Aborts the model call and the tools; resolves once it ended. */
export async function cancelRun(runId: string): Promise<{ status: RunStatus } | null> {
  await ensureRecovered();
  const run = getLiveRun(runId);
  if (!run) {
    const row = await loadRow(runId);
    return row ? { status: row.status as RunStatus } : null;
  }
  if (!run.closed) {
    run.controller.abort();
    // The loop stops at once (a tool that ignores its signal is no longer waited for); the final
    // save follows. Wait a little so the answer can say "cancelled".
    await Promise.race([run.finished, new Promise((r) => setTimeout(r, 5000).unref?.())]);
  }
  return { status: run.status };
}

/** Stop a run without waiting (the legacy route's disconnect). */
export function abortRun(runId: string): void {
  const run = getLiveRun(runId);
  if (run && !run.closed) run.controller.abort();
}

export type ConfirmOutcome = "ok" | "not_found" | "not_pending";

/**
 * POST /api/ai/runs/[runId]/confirm. The answer covers this one card only: approving never turns
 * asking off, so the next spend asks again.
 */
export async function answerConfirm(runId: string, confirmId: string, approve: boolean): Promise<ConfirmOutcome> {
  await ensureRecovered();
  const run = getLiveRun(runId);
  if (!run) return "not_found";
  const pending = run.confirms.get(confirmId);
  if (!pending) return "not_pending";
  pending.resolve(approve);
  return "ok";
}

export type ChoiceOutcome = "ok" | "not_found" | "not_pending" | "bad_values";

/**
 * POST /api/ai/runs/[runId]/choice. Every key must be one of the card's fields, and every value of
 * a field that is SHOWING (showWhen, read against the answer as it counts — protocol.ts
 * choiceValuesShown) must pass choiceValueValid: an option it offered, or text within its limit.
 * Anything else is `bad_values` and the card keeps waiting. A value sent for a hidden field is
 * ignored (it keeps its default: the "what should change?" typed before the user went back to
 * Approve is not a request), and a field the answer leaves out keeps its default, so the `chosen`
 * event (and the saved turn) always carry the whole answer. `cancel` resolves the card to null.
 */
export async function answerChoice(
  runId: string,
  choiceId: string,
  answer: { values?: Record<string, unknown>; cancel?: boolean },
): Promise<ChoiceOutcome> {
  await ensureRecovered();
  const run = getLiveRun(runId);
  if (!run) return "not_found";
  const pending = run.choices.get(choiceId);
  if (!pending) return "not_pending";
  if (answer.cancel === true) {
    pending.resolve(null);
    return "ok";
  }
  const given = answer.values;
  if (!given || typeof given !== "object" || Array.isArray(given)) return "bad_values";
  const fields = new Map(pending.choice.fields.map((f) => [f.key, f]));
  const sent: Record<string, string> = {};
  for (const [key, value] of Object.entries(given)) {
    const field = fields.get(key);
    // A value is only ever a string; whether it fits is judged below, once it is known to count.
    if (!field || typeof value !== "string") return "bad_values";
    sent[key] = field.kind !== "text" && CUSTOM_COLORS_RE.test(value) ? value.toLowerCase() : value;
  }
  const values = choiceValuesShown(pending.choice.fields, sent);
  for (const f of pending.choice.fields) {
    if (f.key in sent && choiceFieldShown(f, values) && !choiceValueValid(f, values[f.key])) return "bad_values";
  }
  pending.resolve(values);
  return "ok";
}
