/**
 * What a chat surface shows for one assistant reply, worked out from a run's events (live) or
 * from the saved message (history). Pure — no React, no fetch — so the chat page, the Dock's
 * mini chat and the tests all read the same rules.
 *
 * The three layers the protocol describes (lib/ai/agent/protocol.ts):
 *   1. while it works: one live line + elapsed time (no tool cards);
 *   2. when done: "What I looked at (N)" — the step lines, with the narration inside;
 *   3. the answer, then a card per artifact.
 *
 * Narration vs answer: `content` events carry the model call they came from (`round`). A round
 * that went on to call tools was the model talking to itself ("I'll check Search Console"), so it
 * belongs in the transcript, not glued onto the answer. A round is narration when a step STARTED
 * after its last delta; the final round has no step after it, and its text is the answer. While a
 * round streams it reads as the answer until a step proves otherwise.
 *
 * Two things stop a run for the user: a confirm (Approve / Skip before a spend) and a choice card
 * (a template, colours, a brand before a tool goes on). Both are drawn from the events while open,
 * and once settled they are transcript lines ("You approved", "You chose: …").
 */

import { cutText } from "./answerText";
import {
  choiceFieldShown,
  choiceValuesShown,
  choiceWaitingLine,
  isInAppHref,
  isTerminalRun,
  parseCustomColors,
  type RunArtifact,
  type RunChoice,
  type RunConfirm,
  type RunEvent,
  type RunMessageExtras,
  type RunPlan,
  type RunStatus,
  type RunStep,
  type SpendKind,
} from "@/lib/ai/agent/protocol";
import type { ChatMemoryItem, ChatUsage } from "@/lib/ai/chat";

/** "starting": the user pressed Send and no event has arrived yet (or the start failed locally). */
export type ViewStatus = RunStatus | "starting";

export interface ConfirmView {
  confirm: RunConfirm;
  /** null while it waits for the user; true/false once answered (or timed out → false). */
  approved: boolean | null;
  /**
   * Who settled it, when that is known: "you" — the user answered it in this window (now or
   * before a reload); "timeout" — nobody answered for the server's ten minutes. The `confirmed`
   * event only carries approved true/false, so an unknown false is a spend that did not run, and
   * the transcript must not tell the user they turned down a question they never saw.
   */
  by?: "you" | "timeout";
}

/**
 * How long the server waits on a confirm before it counts as declined (lib/ai/agent/loop.ts
 * `confirmTimeoutMs`; that file is server-side, so the number is repeated here). A refusal that
 * arrives this long after its question was a timeout, not the user's Skip.
 */
export const CONFIRM_TIMEOUT_MS = 10 * 60_000;
/** The same for a choice card (`choiceTimeoutMs`): a null this long after the card was the timeout. */
export const CHOICE_TIMEOUT_MS = 10 * 60_000;
/** …and for an approval card, one with a preview (`approvalTimeoutMs`). */
export const APPROVAL_TIMEOUT_MS = 60 * 60_000;
/** Slack for clocks and a slow event: a Skip pressed in the last 30 s still reads as the user's. */
const TIMEOUT_SLACK_MS = 30_000;

export interface ChoiceView {
  choice: RunChoice;
  /** The answer; null while the card waits, and once settled with nothing chosen. */
  values: Record<string, string> | null;
  /**
   * The server settled it (`chosen`), or the saved turn ended: an unsettled card is the one the
   * user can still answer. Settled with null values = nobody chose (Cancel, timeout, Stop, the
   * app closed) and the tool did not go on.
   */
  settled: boolean;
  /** "you": answered (or cancelled) in this window; "timeout": nobody answered for ten minutes. */
  by?: "you" | "timeout";
}

export interface RunView {
  status: ViewStatus;
  steps: RunStep[];
  narration: string;
  answer: string;
  artifacts: RunArtifact[];
  confirms: ConfirmView[];
  choices: ChoiceView[];
  error: { code: string; message: string } | null;
  memories: ChatMemoryItem[];
  model?: string;
  usage?: ChatUsage;
  /** ISO time of the first event — the run's start. */
  startedAt: string | null;
  /** ISO time of the terminal `run` event. */
  endedAt: string | null;
  /** Saved messages carry the duration instead of the two timestamps. */
  durationMs?: number;
  /** The one line shown while it works. */
  liveLine: string;
  /** Counted progress of the latest long job ("120 of 500 pages"), while it is the newest news. */
  progress: { done: number; total: number } | null;
  lastSeq: number;
  /** The plan the user approved for this reply (plan_steps); its ticks are planProgress. */
  plan: RunPlan | null;
}

export const EMPTY_VIEW: RunView = {
  status: "starting",
  steps: [],
  narration: "",
  answer: "",
  artifacts: [],
  confirms: [],
  choices: [],
  error: null,
  memories: [],
  startedAt: null,
  endedAt: null,
  liveLine: "Starting…",
  progress: null,
  lastSeq: 0,
  plan: null,
};

export const isWorking = (status: ViewStatus): boolean => status === "starting" || !isTerminalRun(status);

/** Fold a run's events (in seq order, duplicates allowed) into what a surface draws. */
export function reduceRun(events: readonly RunEvent[]): RunView {
  if (!events.length) return EMPTY_VIEW;

  let status: ViewStatus = "starting";
  let model: string | undefined;
  let usage: ChatUsage | undefined;
  let error: RunView["error"] = null;
  let memories: ChatMemoryItem[] = [];
  let startedAt: string | null = null;
  let endedAt: string | null = null;
  let lastSeq = 0;

  const steps = new Map<string, RunStep>();
  /** The seq a step first appeared at — what decides whether a round was narration. */
  const stepStarts: number[] = [];
  const rounds = new Map<number, { text: string; lastSeq: number }>();
  const artifacts = new Map<string, RunArtifact>();
  const confirms = new Map<string, ConfirmView>();
  /** When each question was asked — a refusal ten minutes later was the server's timeout. */
  const askedAt = new Map<string, number>();
  const choices = new Map<string, ChoiceView>();
  const seen = new Set<number>();
  const live: RunEvent[] = [];
  let progress: RunView["progress"] = null;
  let plan: RunPlan | null = null;

  for (const e of events) {
    // A resumed stream can hand the same event over twice; the seq says so.
    if (seen.has(e.seq)) continue;
    seen.add(e.seq);
    live.push(e);
    if (e.seq > lastSeq) lastSeq = e.seq;
    if (!startedAt) startedAt = e.at;

    switch (e.type) {
      case "run":
        status = e.status;
        if (e.model) model = e.model;
        if (isTerminalRun(e.status)) endedAt = e.at;
        break;
      case "memory":
        memories = e.items;
        break;
      case "step":
        if (!steps.has(e.step.id)) {
          stepStarts.push(e.seq);
          // A new step is newer news than the last job's count.
          progress = null;
        }
        steps.set(e.step.id, { ...steps.get(e.step.id), ...e.step });
        break;
      case "content": {
        const r = rounds.get(e.round) ?? { text: "", lastSeq: 0 };
        rounds.set(e.round, { text: r.text + e.delta, lastSeq: e.seq });
        break;
      }
      case "artifact":
        artifacts.set(e.artifact.id, e.artifact);
        break;
      case "confirm":
        confirms.set(e.confirm.id, { confirm: e.confirm, approved: confirms.get(e.confirm.id)?.approved ?? null });
        if (!askedAt.has(e.confirm.id)) askedAt.set(e.confirm.id, Date.parse(e.at));
        break;
      case "confirmed": {
        const c = confirms.get(e.confirmId);
        if (!c) break;
        const waited = Date.parse(e.at) - (askedAt.get(e.confirmId) ?? NaN);
        const timedOut = !e.approved && Number.isFinite(waited) && waited >= CONFIRM_TIMEOUT_MS - TIMEOUT_SLACK_MS;
        confirms.set(e.confirmId, { ...c, approved: e.approved, ...(timedOut ? { by: "timeout" as const } : {}) });
        break;
      }
      case "choice": {
        const prev = choices.get(e.choice.id);
        choices.set(e.choice.id, { choice: e.choice, values: prev?.values ?? null, settled: prev?.settled ?? false });
        if (!askedAt.has(e.choice.id)) askedAt.set(e.choice.id, Date.parse(e.at));
        break;
      }
      case "chosen": {
        const c = choices.get(e.choiceId);
        if (!c) break;
        const waited = Date.parse(e.at) - (askedAt.get(e.choiceId) ?? NaN);
        const timedOut = !e.values && Number.isFinite(waited) && waited >= (c.choice.preview ? APPROVAL_TIMEOUT_MS : CHOICE_TIMEOUT_MS) - TIMEOUT_SLACK_MS;
        choices.set(e.choiceId, { ...c, values: e.values, settled: true, ...(timedOut ? { by: "timeout" as const } : {}) });
        break;
      }
      case "error":
        error = { code: e.code, message: e.message };
        break;
      case "usage":
        usage = e.usage;
        break;
      case "plan":
        plan = e.plan;
        break;
      case "status":
        progress =
          typeof e.done === "number" && typeof e.total === "number" && e.total > 0
            ? { done: Math.min(Math.max(0, e.done), e.total), total: e.total }
            : null;
        break;
    }
  }

  const { narration, answer } = splitRounds(rounds, stepStarts);
  const working = isWorking(status);
  return {
    status,
    steps: [...steps.values()],
    narration,
    answer,
    artifacts: [...artifacts.values()],
    confirms: [...confirms.values()],
    choices: [...choices.values()],
    error,
    memories,
    model,
    usage,
    startedAt,
    endedAt,
    liveLine: working ? liveLineOf(live, steps, confirms, choices) : "",
    progress: working ? progress : null,
    lastSeq,
    plan,
  };
}

/**
 * The one line while it works: the newest job status, else the step still running, else the
 * question or choice card waiting for the user — judged by each step's, confirm's and card's
 * LATEST state. (The
 * protocol's liveLine reads events one by one, so a step's own "running" event is still found
 * behind its "done" one and a finished step's label stays on as if it were running.) Text
 * streaming with no step after it is the model writing ("Writing the reply…"); after a finished
 * step it is deciding what to do next ("Working…").
 */
export function liveLineOf(
  events: readonly RunEvent[],
  steps: ReadonlyMap<string, RunStep>,
  confirms: ReadonlyMap<string, ConfirmView>,
  choices: ReadonlyMap<string, ChoiceView> = new Map(),
): string {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.type === "status") return e.text;
    if (e.type === "step") {
      if (steps.get(e.step.id)?.status === "running") return steps.get(e.step.id)!.label;
      return "Working…";
    }
    if (e.type === "confirm" && confirms.get(e.confirm.id)?.approved === null) return e.confirm.title;
    if (e.type === "choice" && choices.get(e.choice.id)?.settled === false) return choiceWaitingLine(e.choice);
    if (e.type === "content" && e.delta.trim()) return "Writing the reply…";
    if (e.type === "run" && isTerminalRun(e.status)) break;
  }
  return "Working…";
}

/** Rounds in order; each is narration when a step started after it, the last plain one is the answer. */
export function splitRounds(
  rounds: ReadonlyMap<number, { text: string; lastSeq: number }>,
  stepStarts: readonly number[],
): { narration: string; answer: string } {
  const ordered = [...rounds.entries()].sort((a, b) => a[0] - b[0]);
  const told: string[] = [];
  let answer = "";
  ordered.forEach(([, round], i) => {
    const text = round.text.trim();
    if (!text) return;
    const ledToTools = stepStarts.some((seq) => seq > round.lastSeq);
    if (ledToTools || i < ordered.length - 1) told.push(text);
    else answer = round.text;
  });
  return { narration: told.join("\n\n"), answer };
}

/* ───────────────────────────── saved messages ───────────────────────────── */

/** The slice of a saved assistant message this file reads (ChatMessage + the run extras). */
export interface SavedAssistant extends RunMessageExtras {
  content: string;
  createdAt?: string;
  model?: string;
  memories?: ChatMemoryItem[] | { id: string; kind: string; content: string }[];
  /** Replies saved in the older format: a card per tool. Read only for their headline, as transcript lines. */
  toolRuns?: { id: string; name: string; label: string; status: string; summary?: { headline?: string }; error?: string }[];
  /** A reply that never reached the server (the start request failed) — kept on screen only. */
  localError?: string;
}

/** The older format has a failed reply's warning into its text, behind a warning sign. */
const LEGACY_WARNING = /(?:^|\n\n)⚠️?\s*([^\n]*)\s*$/;

/** What a saved reply looked like, as the same view a live run produces. */
export function viewFromMessage(msg: SavedAssistant): RunView {
  let answer = msg.content ?? "";
  let error: RunView["error"] = msg.localError ? { code: "local", message: msg.localError } : null;
  if (!msg.runId) {
    const warn = LEGACY_WARNING.exec(answer);
    if (warn) {
      answer = answer.slice(0, warn.index).trimEnd();
      error = { code: "legacy", message: warn[1].trim() };
    }
  }

  const steps: RunStep[] = msg.steps?.length
    ? msg.steps
    : (msg.toolRuns ?? []).map((run) => ({
        id: run.id,
        kind: "tool" as const,
        label: run.label,
        detail: run.status === "error" ? run.error : run.summary?.headline,
        status: run.status === "error" ? ("error" as const) : ("done" as const),
        tool: run.name,
        startedAt: msg.createdAt ?? "",
      }));
  const memories = (msg.memories ?? []) as ChatMemoryItem[];
  // Old replies showed the Brain recall as a chip; it is a transcript line now.
  if (!msg.steps?.length && memories.length) {
    steps.unshift({
      id: "memory",
      kind: "memory",
      label: `Recalled ${memories.length} thing${memories.length === 1 ? "" : "s"} from your Brain`,
      status: "done",
      startedAt: msg.createdAt ?? "",
    });
  }

  // An older saved reply cut off part-way is a failed reply with some text, not a finished one.
  const status: ViewStatus = msg.localError ? "error" : (msg.runStatus ?? (error ? "error" : "done"));
  // The answered questions, so a reloaded turn still says what was approved. One still open is
  // left to the live run's events: a card drawn from the save could be answered twice.
  const confirms: ConfirmView[] = (msg.confirms ?? [])
    .filter((c) => c && c.confirm && typeof c.approved === "boolean")
    .map((c) => ({ confirm: c.confirm, approved: c.approved }));
  // The same for choice cards: an answered one, or — once the turn has ended — one nobody
  // answered (null, settled: it can no longer be chosen). A card still open while the turn works
  // is the live run's to draw, so it can never be answered twice.
  const ended = !isWorking(status);
  const choices: ChoiceView[] = (msg.choices ?? [])
    .filter((c) => c && c.choice && Array.isArray(c.choice.fields) && (c.values ? typeof c.values === "object" : ended))
    .map((c) => ({ choice: c.choice, values: c.values ?? null, settled: true }));
  return {
    status,
    steps,
    narration: msg.narration ?? "",
    answer,
    artifacts: msg.artifacts ?? [],
    confirms,
    choices,
    error,
    memories,
    model: msg.model,
    // A finished reply's time is its saved duration; without one (an older reply) there is no "worked for".
    startedAt: isWorking(status) ? (msg.createdAt ?? null) : null,
    endedAt: null,
    durationMs: msg.durationMs,
    liveLine: isWorking(status) ? "Working…" : "",
    progress: null,
    lastSeq: 0,
    plan: msg.plan?.steps?.length ? msg.plan : null,
  };
}

/**
 * A live run's view laid over the saved message it writes into. The events are the truth while
 * they are on screen; the saved copy fills in what a replay no longer carries (the server drops
 * content deltas from the stored log once the message is saved).
 */
export function mergeViews(live: RunView, saved: RunView | null): RunView {
  if (!saved) return live;
  return {
    ...live,
    answer: live.answer || saved.answer,
    narration: live.narration || saved.narration,
    steps: live.steps.length ? live.steps : saved.steps,
    artifacts: live.artifacts.length ? live.artifacts : saved.artifacts,
    confirms: live.confirms.length ? live.confirms : saved.confirms,
    choices: live.choices.length ? live.choices : saved.choices,
    durationMs: live.durationMs ?? saved.durationMs,
    startedAt: live.startedAt ?? saved.startedAt,
    plan: live.plan ?? saved.plan,
  };
}

/* ───────────────────────────── words ───────────────────────────── */

/** "8 s", "1 min 12 s", "1 h 4 min" — elapsed and "worked for" times. */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** How long the run took (or has taken so far), when the view knows. */
export function elapsedMs(view: RunView, now = Date.now()): number | null {
  if (view.durationMs != null) return view.durationMs;
  if (!view.startedAt) return null;
  const start = Date.parse(view.startedAt);
  const end = view.endedAt ? Date.parse(view.endedAt) : now;
  return Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : null;
}

/**
 * A step's detail as the user reads it. A declined spend comes back as the tool's note to the
 * model ("Skipped: Write … — the user did not approve it."); the transcript already marks the
 * step skipped and adds "You skipped — …", so that note is dropped rather than shown in the
 * model's words.
 */
export function stepDetailText(step: Pick<RunStep, "status" | "detail">): string | undefined {
  const detail = step.detail?.trim();
  if (!detail) return undefined;
  if (step.status === "skipped" && /^(skipped|not run|not started|not continued)\b/i.test(detail)) return undefined;
  return detail;
}

/**
 * The answers given in this window laid over a view: a question still open here but answered
 * by the user reads as answered (until the server's `confirmed` event says the same), and one
 * the server settled the way the user answered is marked as theirs.
 */
export function withAnswers(view: RunView, answers: ReadonlyMap<string, boolean>): RunView {
  if (!answers.size || !view.confirms.some((c) => answers.has(c.confirm.id))) return view;
  return {
    ...view,
    confirms: view.confirms.map((c) => {
      const mine = answers.get(c.confirm.id);
      if (mine === undefined) return c;
      if (c.approved === null) return { ...c, approved: mine, by: "you" };
      return c.approved === mine ? { ...c, by: "you" } : c;
    }),
  };
}

/**
 * The user's choices made in this window laid over a view (null = Cancel), as withAnswers does
 * for confirms: an open card the user answered reads settled at once, until the server's
 * `chosen` says the same; one the server settled the way the user answered is marked theirs.
 */
export function withChoices(view: RunView, mine: ReadonlyMap<string, Record<string, string> | null>): RunView {
  if (!mine.size || !view.choices.some((c) => mine.has(c.choice.id))) return view;
  return {
    ...view,
    choices: view.choices.map((c) => {
      if (!mine.has(c.choice.id)) return c;
      const values = mine.get(c.choice.id) ?? null;
      if (!c.settled) return { ...c, values: values ? choiceValuesShown(c.choice.fields, values) : null, settled: true, by: "you" };
      return (c.values === null) === (values === null) ? { ...c, by: "you" } : c;
    }),
  };
}

/** Each field's preselected value. */
export const defaultsOf = (choice: RunChoice): Record<string, string> =>
  Object.fromEntries(choice.fields.map((f) => [f.key, f.default]));

/** True while the run waits on the user: a spend question or a choice card still open. */
export const needsAnswerOf = (view: RunView): boolean =>
  isWorking(view.status) && (view.confirms.some((c) => c.approved === null) || view.choices.some((c) => !c.settled));

/**
 * What a settled choice says in the transcript: "You chose" with the picks, or why nothing was
 * chosen — the user's Cancel, nobody answering, or (Stop, the app closed, another window) just
 * that it was not chosen.
 */
export function choiceOutcome(c: Pick<ChoiceView, "values" | "by">): string {
  if (c.values) return "You chose";
  if (c.by === "you") return "You cancelled";
  if (c.by === "timeout") return "No answer, not started";
  return "Not chosen";
}

/** Typed words as one transcript line: flattened, and cut at `max`. */
const oneLine = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${cutText(flat, max - 1).trimEnd()}…` : flat;
};

/**
 * The picks in words, one per field, by the options' labels: "Template: Bold grid · Brand:
 * kelmio.example · Colours: Custom (#111111, #ff3b30)". A value that is not on the card (an older
 * save) is shown as it is. Typed text reads as one short line; a field that was not showing, an
 * empty one, and an edited preview (a whole document) are left out.
 */
export function choiceSummary(choice: RunChoice, values: Record<string, string>): string {
  return choice.fields
    .filter((f) => typeof values[f.key] === "string" && choiceFieldShown(f, values) && !f.editsPreview)
    .filter((f) => f.kind !== "text" || values[f.key].trim())
    .map((f) => {
      const value = values[f.key];
      if (f.kind === "text") return `${f.label}: ${oneLine(value, 80)}`;
      const custom = parseCustomColors(value);
      const label = custom ? `Custom (${custom.join(", ")})` : (f.options.find((o) => o.id === value)?.label ?? value);
      return `${f.label}: ${label}`;
    })
    .join(" · ");
}

/**
 * A settled approval card (one with a preview: an outline, a draft, a slide script — kit.askApproval)
 * as the transcript words it, or null for any other card. "You approved: <title>", "You edited and
 * approved: <title>", "You asked for changes: <their notes, cut>"; with nothing chosen, why — the
 * user's Cancel, nobody answering, or just that it was not approved.
 */
export function approvalOutcome(c: Pick<ChoiceView, "choice" | "values" | "by">): { outcome: string; about: string } | null {
  const { choice, values } = c;
  if (!choice.preview) return null;
  if (!values) {
    const outcome = c.by === "you" ? "You cancelled" : c.by === "timeout" ? "No answer, not continued" : "Not approved";
    return { outcome, about: choice.title };
  }
  const shown = (f: RunChoice["fields"][number]) => choiceFieldShown(f, values);
  // "revise" is the answer kit.askApproval offers for "make changes first"; it is the only one that is not a yes.
  if (choice.fields.some((f) => f.kind !== "text" && shown(f) && values[f.key] === "revise")) {
    const notes = choice.fields
      .filter((f) => f.kind === "text" && !f.editsPreview && shown(f) && values[f.key]?.trim())
      .map((f) => values[f.key])
      .join(" ");
    return { outcome: "You asked for changes", about: notes.trim() ? oneLine(notes, 160) : choice.title };
  }
  const edited = choice.fields.some((f) => f.editsPreview && typeof values[f.key] === "string" && values[f.key] !== f.default);
  return { outcome: edited ? "You edited and approved" : "You approved", about: choice.title };
}

/**
 * A settled question as the transcript words it. Only a refusal known to be the user's says
 * "You skipped"; a timeout says nobody answered; any other refusal (Stop, the app closed, an
 * answer from another window) just says the spend did not run.
 */
export function confirmOutcome(c: Pick<ConfirmView, "approved" | "by">): string {
  if (c.approved) return "You approved";
  if (c.by === "you") return "You skipped";
  if (c.by === "timeout") return "No answer, not run";
  return "Not run";
}

/**
 * What a spend kind costs, in the plain words the confirm card says under every question:
 * `short` names the cost, `cost` says whose account pays it (or what limit it uses up).
 */
export const SPEND_WORDS: Record<SpendKind, { short: string; cost: string }> = {
  dataforseo: { short: "Costs DataForSEO credits", cost: "Billed to your DataForSEO account." },
  ai: { short: "Costs AI usage", cost: "Counts against your AI plan, or is billed to your AI provider's API key." },
  image: { short: "Costs image generation", cost: "Billed to your OpenAI API key; images cost more than text." },
  quota: { short: "Uses URL Inspection quota", cost: "Google allows 2,000 inspections a day per property, shared with the rest of the app." },
  x: { short: "Costs X data credits", cost: "Billed to your account with the X data provider." },
  embeddings: { short: "Costs embeddings", cost: "Billed to your OpenAI or OpenRouter API key, a small amount for each page it embeds." },
};

/**
 * The sentence inside a provider's error ("stream 429: {"error":{"message":"Rate limit exceeded."}}"),
 * or null when the text isn't one. Its JSON is never shown, even when no sentence can be found in it.
 */
function providerSentence(text: string): string | null {
  // All of the message, or after a status code: braces in an ordinary sentence aren't this.
  const json = /^(?:[A-Za-z ]{0,20}\d{3}:?\s*)?(\{\s*"[\s\S]*)$/.exec(text)?.[1];
  if (!json) return null;
  try {
    const body = JSON.parse(json) as { error?: { message?: unknown } | string; message?: unknown };
    const said = typeof body.error === "object" ? body.error?.message : (body.error ?? body.message);
    return typeof said === "string" ? said.trim() : "";
  } catch {
    // Cut short by the server.
    return "";
  }
}

/**
 * A run's failure in plain words. The server's message is used when it reads like a sentence
 * (most do); codes, a provider's JSON and stack-shaped text are replaced, never shown raw.
 */
export function plainError(error: { code: string; message: string } | null): string {
  if (!error) return "Something went wrong and the reply stopped.";
  const raw = (error.message ?? "").trim();
  const msg = providerSentence(raw) ?? raw;
  if (/failed to fetch|networkerror|load failed|econnrefused|fetch failed/i.test(msg))
    return "RanknestAI's local server didn't answer.";
  if (error.code === "no_ai" || /no (ai|model) (is )?(set up|configured)/i.test(msg))
    return "No AI model is set up yet. Choose one in Settings → API keys & models.";
  if (error.code === "timeout" || /timed? ?out/i.test(msg)) return "It took too long and stopped.";
  if (msg && msg.length <= 300 && /\s/.test(msg) && !/^\w+Error:|\bat \S+:\d+/.test(msg)) return msg;
  return "Something went wrong and the reply stopped.";
}

/** The Library file URL of an artifact, as a download (null when the artifact is not one file). */
export function downloadHrefOf(href: string): string | null {
  if (!href.startsWith("/api/library/file?")) return null;
  return /[?&]download=1(?:&|$)/.test(href) ? href : `${href}&download=1`;
}

/**
 * Where "Open" goes for an artifact, in the app: a Library file opens on its Library page (never
 * the raw file in the window), an in-app page as it is. null when there is nowhere in-app to go.
 */
export function openHrefOf(a: Pick<RunArtifact, "href" | "libraryId" | "librarySeq">): string | null {
  if (a.libraryId || a.librarySeq != null) return `/library/item/${encodeURIComponent(String(a.librarySeq ?? a.libraryId))}`;
  if (inAppPageHref(a.href)) return a.href;
  return null;
}

/** An in-app PAGE (navigated in place). API paths are in-app too, but navigating to one leaves the app. */
export const inAppPageHref = (href: string): boolean => isInAppHref(href) && !href.startsWith("/api/");

/**
 * A Library address looked up in the Library the chat's files are filed in. A run registers its
 * deliverables under the conversation's property, and Library lookups default to the property in
 * the header — so with "All properties" on, a chat from another property found nothing. Only
 * Library item pages and item lookups take the scope (`?siteUrl=`, which the item route reads);
 * every other href, and an empty scope (General, which the route cannot name), is left as it is.
 */
export function libraryScopedHref(href: string, scope: string | null | undefined): string {
  if (!scope || !/^\/(?:library\/item|api\/library)\/[^/?#]+(?:[?#]|$)/.test(href) || href.startsWith("/api/library/file")) {
    return href;
  }
  if (/[?&]siteUrl=/.test(href)) return href;
  const hash = href.indexOf("#");
  const [path, frag] = hash >= 0 ? [href.slice(0, hash), href.slice(hash)] : [href, ""];
  return `${path}${path.includes("?") ? "&" : "?"}siteUrl=${encodeURIComponent(scope)}${frag}`;
}
